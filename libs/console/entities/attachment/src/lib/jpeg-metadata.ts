/**
 * Removes location and device data from a JPEG before it is uploaded (#1555, threat model F16): metadata segments are
 * cut out of the file, the picture data is passed through untouched, nothing is decoded or encoded again.
 *
 * Kept: everything a decoder needs (tables, frame and scan headers, scan data), the JFIF header without its thumbnail,
 * the colour profile (`ICC_PROFILE`; without it a phone's wide-gamut photo changes colour) and Adobe's transform flag at
 * its fixed length. The profile is copied whole, so what it says of itself stays: it can name a device's maker and model.
 * Dropped: every other `APPn` segment (EXIF with GPS, model and thumbnail, XMP, IPTC, maker notes, the MPF index),
 * comments, and whatever follows the image's end — phones append further whole JPEGs and clips there, each with its own
 * EXIF. The orientation is written back in a fresh EXIF block that holds only that tag.
 *
 * The input is untrusted. The scan only moves forward, reads inside the file's bounds, and never throws: anything it
 * cannot follow to the image's end is `unreadable`, and the caller does not upload that file. Sending it as it is could
 * publish where a photo was taken without anyone knowing, so the control refuses it and says why. That includes a
 * picture cut short before its end marker, though it would open: its last scan runs to the end of the file, so text
 * appended there looks like picture data. A table or header segment must be exactly as long as its own content, so
 * nothing rides behind it. What is written inside the picture data or the colour profile itself is not judged.
 */
export type JpegMetadataResult =
  /** Not a JPEG by its first bytes, whatever its name says: nothing to remove. */
  | { readonly kind: 'not-jpeg' }
  | { readonly kind: 'cleaned'; readonly file: Blob }
  | { readonly kind: 'unreadable' }
  /** Over `JPEG_CLEAN_MAX_BYTES`: not even read. */
  | { readonly kind: 'too-large' };

/**
 * The file is held in memory while it is cleaned, and a phone's browser kills a page that takes too much. Cameras stay
 * well under this; a larger JPEG is refused rather than sent with its metadata.
 */
export const JPEG_CLEAN_MAX_BYTES = 50_000_000;

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const TEM = 0x01;
const FIRST_FRAME = 0xc0;
const DHT = 0xc4;
const JPG = 0xc8;
const DAC = 0xcc;
const DQT = 0xdb;
const DNL = 0xdc;
const DRI = 0xdd;
const EXP = 0xdf;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
const COM = 0xfe;

const JFIF = [0x4a, 0x46, 0x49, 0x46, 0x00];
const EXIF = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
const ICC_PROFILE = [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00];
const ADOBE = [0x41, 0x64, 0x6f, 0x62, 0x65];
/** Marker, length, `JFIF\0`, version, units, density, and a 0 × 0 thumbnail. */
const JFIF_SEGMENT_BYTES = 18;
/** Marker, length, `Adobe`, version, two flag words, the colour transform. */
const ADOBE_SEGMENT_BYTES = 16;

const ORIENTATION_TAG = 0x0112;
const TIFF_SHORT = 3;

export async function withoutJpegMetadata(file: Blob): Promise<JpegMetadataResult> {
  try {
    const head = new Uint8Array(await file.slice(0, 3).arrayBuffer());
    if (head[0] !== 0xff || head[1] !== SOI || head[2] !== 0xff) {
      return { kind: 'not-jpeg' };
    }
    if (file.size > JPEG_CLEAN_MAX_BYTES) {
      return { kind: 'too-large' };
    }
    const kept = keptPiecesOf(new Uint8Array(await file.arrayBuffer()));
    return kept === null
      ? { kind: 'unreadable' }
      : { kind: 'cleaned', file: new Blob([...kept], { type: 'image/jpeg' }) };
  } catch {
    // The browser could not read the file (it moved, or memory ran out): as unreadable to us as a broken one.
    return { kind: 'unreadable' };
  }
}

type Bytes = Uint8Array<ArrayBuffer>;

/** The pieces of the cleaned file in order, or `null` when the segments cannot be followed. */
function keptPiecesOf(bytes: Bytes): readonly Bytes[] | null {
  const segments: Bytes[] = [];
  let jfif: Bytes | null = null;
  let orientation: number | null = null;
  let hasScan = false;
  let at = 2;

  while (at < bytes.length) {
    if (bytes[at] !== 0xff) {
      return null;
    }
    // Any number of 0xff may pad a marker.
    while (bytes[at + 1] === 0xff) {
      at += 1;
    }
    const marker = bytes[at + 1];
    if (marker === undefined || marker === 0x00 || marker === SOI) {
      return null;
    }
    if (marker === EOI) {
      if (!hasScan) {
        return null;
      }
      segments.push(bytes.subarray(at, at + 2));
      return assembled(bytes, jfif, orientation, segments);
    }
    if (marker === TEM || isRestart(marker)) {
      segments.push(bytes.subarray(at, at + 2));
      at += 2;
      continue;
    }
    const length = uint16(bytes, at + 2);
    const end = at + 2 + (length ?? 0);
    if (length === null || length < 2 || end > bytes.length) {
      return null;
    }
    const segment = bytes.subarray(at, end);
    if (marker >= FIRST_FRAME && marker < APP0 && !isExactlyItsContent(marker, segment.subarray(4))) {
      return null;
    }
    if (marker === SOS) {
      hasScan = true;
      const scanEnd = scanEndOf(bytes, end);
      segments.push(bytes.subarray(at, scanEnd));
      at = scanEnd;
      continue;
    }
    if (marker === APP0) {
      jfif ??= jfifWithoutThumbnail(segment);
    } else if (marker === APP1) {
      orientation ??= orientationOf(segment);
    } else if (marker === APP14) {
      const adobe = adobeOnly(segment);
      segments.push(...(adobe === null ? [] : [adobe]));
    } else if (!isMetadata(marker, segment)) {
      segments.push(segment);
    }
    at = end;
  }
  // No end marker: nothing tells the picture's data from what may have been appended to it.
  return null;
}

function assembled(
  bytes: Bytes,
  jfif: Bytes | null,
  orientation: number | null,
  segments: readonly Bytes[],
): readonly Bytes[] {
  return [
    bytes.subarray(0, 2),
    ...(jfif === null ? [] : [jfif]),
    ...(orientation === null || orientation === 1 ? [] : [exifWithOrientation(orientation)]),
    ...segments,
  ];
}

const isRestart = (marker: number): boolean => marker >= 0xd0 && marker <= 0xd7;

function isMetadata(marker: number, segment: Bytes): boolean {
  if (marker === APP2) {
    return !startsWith(segment, ICC_PROFILE);
  }
  // Below 0xc0 and from 0xf0 to 0xfd are reserved for extensions no decoder reads; 0xfe is a comment.
  return marker < FIRST_FRAME || (marker >= APP0 && marker <= COM);
}

/**
 * Whether a table, frame or scan header is exactly as long as what it declares. Decoders refuse one that is not, and
 * whatever filled the difference would otherwise be uploaded unseen.
 */
function isExactlyItsContent(marker: number, data: Bytes): boolean {
  switch (marker) {
    case DQT:
      return isFilledBy(data, (at) => 1 + 64 * (((data[at] ?? 0) >> 4) + 1));
    case DHT:
      return isFilledBy(data, (at) => 17 + data.subarray(at + 1, at + 17).reduce((sum, n) => sum + n, 0));
    case DAC:
      return data.length % 2 === 0;
    case DNL:
    case DRI:
      return data.length === 2;
    case EXP:
      return data.length === 1;
    case SOS:
      return data.length === 4 + 2 * (data[0] ?? 0);
    case JPG:
      return false;
    default:
      return data.length === 6 + 3 * (data[5] ?? 0);
  }
}

/** Whether tables of the length `lengthAt` reads at each one's start fill `data` to its last byte. */
function isFilledBy(data: Bytes, lengthAt: (at: number) => number): boolean {
  let at = 0;
  while (at < data.length) {
    at += lengthAt(at);
  }
  return at === data.length && at > 0;
}

/** Where scan data starting at `from` ends: at the next real marker, or at the end of the file. */
function scanEndOf(bytes: Bytes, from: number): number {
  let at = from;
  while (at < bytes.length) {
    const next = bytes.indexOf(0xff, at);
    if (next === -1) {
      return bytes.length;
    }
    const follower = bytes[next + 1];
    if (follower === undefined) {
      return bytes.length;
    }
    // 0xff00 is a stuffed data byte, restart markers sit inside the scan, a further 0xff is padding.
    if (follower !== 0x00 && !isRestart(follower) && follower !== 0xff) {
      return next;
    }
    at = follower === 0xff ? next + 1 : next + 2;
  }
  return bytes.length;
}

/** Adobe's flag without anything behind it; a shorter one says nothing a decoder reads. */
function adobeOnly(segment: Bytes): Bytes | null {
  if (!startsWith(segment, ADOBE) || segment.length < ADOBE_SEGMENT_BYTES) {
    return null;
  }
  const flag = segment.slice(0, ADOBE_SEGMENT_BYTES);
  flag[2] = 0;
  flag[3] = ADOBE_SEGMENT_BYTES - 2;
  return flag;
}

function jfifWithoutThumbnail(segment: Bytes): Bytes | null {
  if (!startsWith(segment, JFIF) || segment.length < JFIF_SEGMENT_BYTES) {
    return null;
  }
  const header = segment.slice(0, JFIF_SEGMENT_BYTES);
  header[2] = 0;
  header[3] = JFIF_SEGMENT_BYTES - 2;
  header[JFIF_SEGMENT_BYTES - 2] = 0;
  header[JFIF_SEGMENT_BYTES - 1] = 0;
  return header;
}

/** The orientation (1 to 8) an EXIF segment's first directory names; `null` for none, or for one that makes no sense. */
function orientationOf(segment: Bytes): number | null {
  if (!startsWith(segment, EXIF)) {
    return null;
  }
  const tiff = new DataView(segment.buffer, segment.byteOffset + 10, segment.byteLength - 10);
  if (tiff.byteLength < 8) {
    return null;
  }
  const order = tiff.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) {
    return null;
  }
  const isLittle = order === 0x4949;
  const directory = tiff.getUint32(4, isLittle);
  if (directory + 2 > tiff.byteLength) {
    return null;
  }
  // At most 65,535 entries, and each one must lie inside the segment.
  const count = tiff.getUint16(directory, isLittle);
  for (let index = 0; index < count; index += 1) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > tiff.byteLength) {
      return null;
    }
    if (tiff.getUint16(entry, isLittle) === ORIENTATION_TAG) {
      const value = tiff.getUint16(entry + 8, isLittle);
      const isShort = tiff.getUint16(entry + 2, isLittle) === TIFF_SHORT;
      return isShort && value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

/** An EXIF segment with one big-endian directory of one entry: the orientation. */
function exifWithOrientation(orientation: number): Bytes {
  // prettier-ignore
  return Uint8Array.from([
    0xff, APP1, 0x00, 0x22, ...EXIF,
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, TIFF_SHORT, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
}

/** Whether a segment's data (after its marker and length) begins with `signature`. */
function startsWith(segment: Bytes, signature: readonly number[]): boolean {
  return signature.every((byte, index) => segment[4 + index] === byte);
}

function uint16(bytes: Bytes, at: number): number | null {
  const high = bytes[at];
  const low = bytes[at + 1];
  return high === undefined || low === undefined ? null : (high << 8) | low;
}
