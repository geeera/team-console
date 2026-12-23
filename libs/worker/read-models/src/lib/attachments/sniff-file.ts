import {
  ATTACHMENT_IMAGE_MAX_PIXELS,
  ATTACHMENT_SNIFF_BYTES,
  isAttachmentMediaType,
  type AttachmentKind,
  type AttachmentMediaType,
  type DesignImageType,
} from '@shared/contracts';
import { imageMediaTypeOf, imageTypeOfBytes } from '../designs/image-magic';

/**
 * What an uploaded file is, decided by its first `ATTACHMENT_SNIFF_BYTES` alone (#1555, ADR 0016 decision 4): a closed
 * list, and `application/octet-stream` for everything else. The name and the browser's type are never asked. SVG,
 * HTML and XML are never recognised, not even as text, so markup can only ever be a download (threat model F4). An
 * image whose header claims more than `ATTACHMENT_IMAGE_MAX_PIXELS`, or whose size the header does not show within
 * the bytes read, is a download too (F13): the browser never decodes what the Worker could not bound.
 */

export interface SniffedFile {
  readonly mediaType: AttachmentMediaType;
  readonly kind: AttachmentKind;
}

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

const DOWNLOAD: SniffedFile = { mediaType: 'application/octet-stream', kind: 'file' };

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.byteLength < offset + text.length) {
    return false;
  }
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) {
      return false;
    }
  }
  return true;
}

const at = (bytes: Uint8Array, offset: number): number => bytes[offset] ?? 0;
const u16be = (bytes: Uint8Array, offset: number): number => (at(bytes, offset) << 8) | at(bytes, offset + 1);
const u16le = (bytes: Uint8Array, offset: number): number => at(bytes, offset) | (at(bytes, offset + 1) << 8);
const u24le = (bytes: Uint8Array, offset: number): number =>
  u16le(bytes, offset) | (at(bytes, offset + 2) << 16);
const u32be = (bytes: Uint8Array, offset: number): number =>
  ((at(bytes, offset) << 24) >>> 0) + (at(bytes, offset + 1) << 16) + u16be(bytes, offset + 2);

function pngDimensions(bytes: Uint8Array): ImageDimensions | null {
  return bytes.byteLength >= 24 && ascii(bytes, 12, 'IHDR')
    ? { width: u32be(bytes, 16), height: u32be(bytes, 20) }
    : null;
}

function gifDimensions(bytes: Uint8Array): ImageDimensions | null {
  return bytes.byteLength >= 10 ? { width: u16le(bytes, 6), height: u16le(bytes, 8) } : null;
}

function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (ascii(bytes, 12, 'VP8 ') && bytes.byteLength >= 30) {
    // The key frame's start code, then 14-bit sizes (RFC 6386 §9.1).
    if (at(bytes, 23) !== 0x9d || at(bytes, 24) !== 0x01 || at(bytes, 25) !== 0x2a) {
      return null;
    }
    return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
  }
  if (ascii(bytes, 12, 'VP8L') && bytes.byteLength >= 25) {
    if (at(bytes, 20) !== 0x2f) {
      return null;
    }
    const [b1, b2, b3, b4] = [at(bytes, 21), at(bytes, 22), at(bytes, 23), at(bytes, 24)];
    return {
      width: 1 + (((b2 & 0x3f) << 8) | b1),
      height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
    };
  }
  if (ascii(bytes, 12, 'VP8X') && bytes.byteLength >= 30) {
    return { width: 1 + u24le(bytes, 24), height: 1 + u24le(bytes, 27) };
  }
  return null;
}

// Start-of-frame markers carry the size; C4 (Huffman tables), C8 (reserved) and CC (arithmetic coding) do not.
const isStartOfFrame = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    if (at(bytes, offset) !== 0xff) {
      return null;
    }
    const marker = at(bytes, offset + 1);
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) {
      return null;
    }
    if (isStartOfFrame(marker)) {
      return offset + 9 <= bytes.byteLength
        ? { height: u16be(bytes, offset + 5), width: u16be(bytes, offset + 7) }
        : null;
    }
    const length = u16be(bytes, offset + 2);
    if (length < 2) {
      return null;
    }
    offset += 2 + length;
  }
  return null;
}

/** The size an image's header claims, `null` when the bytes read do not show it. */
export function imageDimensionsOf(type: DesignImageType, bytes: Uint8Array): ImageDimensions | null {
  switch (type) {
    case 'png':
      return pngDimensions(bytes);
    case 'gif':
      return gifDimensions(bytes);
    case 'webp':
      return webpDimensions(bytes);
    case 'jpeg':
      return jpegDimensions(bytes);
  }
}

// ISO base media brands: QuickTime, the MP4 audio-only brands, and the MP4 video brands a browser plays.
const QUICKTIME_BRAND = 'qt  ';
const MP4_AUDIO_BRANDS: readonly string[] = ['M4A ', 'M4B '];
const MP4_VIDEO_BRANDS: readonly string[] = [
  'isom',
  'iso2',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'M4VP',
  'dash',
  'mmp4',
  'MSNV',
];

function isoMediaOf(bytes: Uint8Array): SniffedFile | null {
  if (!ascii(bytes, 4, 'ftyp') || bytes.byteLength < 12) {
    return null;
  }
  const brand = String.fromCharCode(...bytes.subarray(8, 12));
  if (brand === QUICKTIME_BRAND) {
    return { mediaType: 'video/quicktime', kind: 'video' };
  }
  if (MP4_AUDIO_BRANDS.includes(brand)) {
    return { mediaType: 'audio/mp4', kind: 'audio' };
  }
  if (MP4_VIDEO_BRANDS.includes(brand)) {
    return { mediaType: 'video/mp4', kind: 'video' };
  }
  return DOWNLOAD;
}

// EBML's DocType element (0x4282), four bytes long, reading `webm`; Matroska in general stays a download.
const WEBM_DOCTYPE = [0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d];

function isWebm(bytes: Uint8Array): boolean {
  if (at(bytes, 0) !== 0x1a || at(bytes, 1) !== 0x45 || at(bytes, 2) !== 0xdf || at(bytes, 3) !== 0xa3) {
    return false;
  }
  const end = Math.min(bytes.byteLength, 64) - WEBM_DOCTYPE.length;
  for (let offset = 4; offset <= end; offset += 1) {
    if (WEBM_DOCTYPE.every((byte, index) => bytes[offset + index] === byte)) {
      return true;
    }
  }
  return false;
}

function audioOf(bytes: Uint8Array): SniffedFile | null {
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE')) {
    return { mediaType: 'audio/wav', kind: 'audio' };
  }
  if (ascii(bytes, 0, 'OggS')) {
    return { mediaType: 'audio/ogg', kind: 'audio' };
  }
  if (ascii(bytes, 0, 'fLaC')) {
    return { mediaType: 'audio/flac', kind: 'audio' };
  }
  if (ascii(bytes, 0, 'ID3')) {
    return { mediaType: 'audio/mpeg', kind: 'audio' };
  }
  // An MPEG audio frame header: the sync bits, a known version and layer III.
  const second = at(bytes, 1);
  if (at(bytes, 0) === 0xff && (second & 0xe0) === 0xe0 && ((second >> 3) & 0x03) !== 0x01) {
    if (((second >> 1) & 0x03) === 0x01) {
      return { mediaType: 'audio/mpeg', kind: 'audio' };
    }
  }
  return null;
}

// Any control character but tab, line feed, form feed, carriage return and escape (ANSI colours in logs).
// eslint-disable-next-line no-control-regex -- control characters are what this looks for
const BINARY = /[\u0000-\u0008\u000b\u000e-\u001a\u001c-\u001f\u007f]/;
// Markup a browser could take for a document: never text, whatever else the file holds.
const MARKUP =
  /<(?:!doctype|!--|\?xml|html|head|body|svg|script|iframe|object|embed|meta|style|link|base|form|math|xsl)\b/i;

function isPlainText(bytes: Uint8Array): boolean {
  let end = bytes.byteLength;
  // A read cut at the sniff limit may split one UTF-8 sequence at its end; drop that partial tail only.
  if (end === ATTACHMENT_SNIFF_BYTES) {
    let back = 0;
    while (back < 3 && end - back - 1 >= 0 && ((bytes[end - back - 1] ?? 0) & 0xc0) === 0x80) {
      back += 1;
    }
    const lead = bytes[end - back - 1] ?? 0;
    const width = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    if (width > back + 1) {
      end -= back + 1;
    }
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, end));
  } catch {
    // Not UTF-8: a binary file, which is a download.
    return false;
  }
  const body = text.startsWith('\ufeff') ? text.slice(1) : text;
  return !BINARY.test(body) && !body.trimStart().startsWith('<') && !MARKUP.test(body);
}

/** The type and kind of a file from its leading bytes (at most `ATTACHMENT_SNIFF_BYTES` are looked at). */
export function sniffFile(leading: Uint8Array): SniffedFile {
  const bytes = leading.subarray(0, ATTACHMENT_SNIFF_BYTES);
  if (bytes.byteLength === 0) {
    return DOWNLOAD;
  }
  const image = imageTypeOfBytes(bytes);
  if (image !== null) {
    const size = imageDimensionsOf(image, bytes);
    const isBounded =
      size !== null &&
      size.width > 0 &&
      size.height > 0 &&
      size.width * size.height <= ATTACHMENT_IMAGE_MAX_PIXELS;
    const mediaType = imageMediaTypeOf(image);
    return isBounded && isAttachmentMediaType(mediaType) ? { mediaType, kind: 'image' } : DOWNLOAD;
  }
  const media = isoMediaOf(bytes);
  if (media !== null) {
    return media;
  }
  if (isWebm(bytes)) {
    return { mediaType: 'video/webm', kind: 'video' };
  }
  const audio = audioOf(bytes);
  if (audio !== null) {
    return audio;
  }
  if (ascii(bytes, 0, '%PDF-')) {
    return { mediaType: 'application/pdf', kind: 'pdf' };
  }
  return isPlainText(bytes) ? { mediaType: 'text/plain', kind: 'text' } : DOWNLOAD;
}
