import { ATTACHMENT_SNIFF_BYTES } from '@shared/contracts';
import { imageDimensionsOf, sniffFile } from './sniff-file';

const bytes = (...values: (number | string | Uint8Array)[]): Uint8Array =>
  Uint8Array.from(
    values.flatMap((value) =>
      typeof value === 'string'
        ? [...new TextEncoder().encode(value)]
        : value instanceof Uint8Array
          ? [...value]
          : [value],
    ),
  );

const be32 = (value: number): number[] => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const be16 = (value: number): number[] => [(value >> 8) & 255, value & 255];
const le16 = (value: number): number[] => [value & 255, (value >> 8) & 255];

const png = (width: number, height: number): Uint8Array =>
  bytes(
    0x89,
    'PNG',
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...be32(13),
    'IHDR',
    ...be32(width),
    ...be32(height),
    8,
    6,
    0,
    0,
    0,
  );

const gif = (width: number, height: number): Uint8Array =>
  bytes('GIF89a', ...le16(width), ...le16(height), 0, 0, 0);

/** A JPEG with an APP0 segment of `appBytes`, then a baseline start of frame. */
const jpeg = (width: number, height: number, appBytes = 14): Uint8Array =>
  bytes(
    0xff,
    0xd8,
    0xff,
    0xe0,
    ...be16(appBytes + 2),
    new Uint8Array(appBytes),
    0xff,
    0xc0,
    ...be16(17),
    8,
    ...be16(height),
    ...be16(width),
    3,
  );

const webpLossy = (width: number, height: number): Uint8Array =>
  bytes(
    'RIFF',
    0,
    0,
    0,
    0,
    'WEBPVP8 ',
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0x9d,
    0x01,
    0x2a,
    ...le16(width),
    ...le16(height),
  );

const webpExtended = (width: number, height: number): Uint8Array => {
  const w = width - 1;
  const h = height - 1;
  return bytes(
    'RIFF',
    0,
    0,
    0,
    0,
    'WEBPVP8X',
    10,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    w & 255,
    (w >> 8) & 255,
    w >> 16,
    h & 255,
    (h >> 8) & 255,
    h >> 16,
  );
};

const webpLossless = (width: number, height: number): Uint8Array => {
  const w = width - 1;
  const h = height - 1;
  return bytes(
    'RIFF',
    0,
    0,
    0,
    0,
    'WEBPVP8L',
    0,
    0,
    0,
    0,
    0x2f,
    w & 0xff,
    ((w >> 8) & 0x3f) | ((h & 0x03) << 6),
    (h >> 2) & 0xff,
    (h >> 10) & 0x0f,
  );
};

describe('sniffFile', () => {
  it.each([
    ['a PNG', png(1920, 1080), 'image/png', 'image'],
    ['a GIF', gif(320, 240), 'image/gif', 'image'],
    ['a JPEG', jpeg(4032, 3024), 'image/jpeg', 'image'],
    ['a lossy WebP', webpLossy(800, 600), 'image/webp', 'image'],
    ['a lossless WebP', webpLossless(800, 600), 'image/webp', 'image'],
    ['an extended WebP', webpExtended(800, 600), 'image/webp', 'image'],
    ['an MP4', bytes(0, 0, 0, 0x20, 'ftypisom', 0, 0, 2, 0), 'video/mp4', 'video'],
    ['a QuickTime movie', bytes(0, 0, 0, 0x14, 'ftypqt  ', 0, 0, 2, 0), 'video/quicktime', 'video'],
    [
      'a WebM',
      bytes(0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, 'webm'),
      'video/webm',
      'video',
    ],
    ['an M4A', bytes(0, 0, 0, 0x20, 'ftypM4A ', 0, 0, 2, 0), 'audio/mp4', 'audio'],
    ['an MP3 with ID3', bytes('ID3', 4, 0, 0, 0, 0, 0, 0), 'audio/mpeg', 'audio'],
    ['an MP3 frame', bytes(0xff, 0xfb, 0x90, 0x64), 'audio/mpeg', 'audio'],
    ['a WAV', bytes('RIFF', 0x24, 0, 0, 0, 'WAVEfmt '), 'audio/wav', 'audio'],
    ['an Ogg', bytes('OggS', 0, 2), 'audio/ogg', 'audio'],
    ['a FLAC', bytes('fLaC', 0, 0, 0, 0x22), 'audio/flac', 'audio'],
    ['a PDF', bytes('%PDF-1.7\n%\u00e2\u00e3'), 'application/pdf', 'pdf'],
    [
      'a log',
      bytes('2026-12-23 10:00:01 INFO started\n\u001b[31merror\u001b[0m: <none>\n'),
      'text/plain',
      'text',
    ],
    ['UTF-8 text with a BOM', bytes(0xef, 0xbb, 0xbf, 'Привет, мир'), 'text/plain', 'text'],
  ] as const)('recognises %s', (_label, leading, mediaType, kind) => {
    expect(sniffFile(leading)).toEqual({ mediaType, kind });
  });

  // Threat model F4: markup is never a recognised type, not even text, so it can only ever be a download.
  it.each([
    ['an SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ['an SVG behind an XML declaration', bytes('<?xml version="1.0"?><svg/>')],
    ['HTML', bytes('<!doctype html><html><body>hi</body></html>')],
    ['HTML after leading blank lines', bytes('\n\n   <html><script>x</script>')],
    ['HTML behind a BOM', bytes(0xef, 0xbb, 0xbf, '<html>')],
    ['text that hides a script tag', bytes('notes\n\nsee <script src=//evil></script>')],
    ['XML', bytes('<?xml version="1.0"?><root/>')],
    ['a Matroska video (not WebM)', bytes(0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x88, 'matroska')],
    ['an unknown ISO brand (HEIC)', bytes(0, 0, 0, 0x18, 'ftypheic', 0, 0, 0, 0)],
    ['a ZIP', bytes('PK', 3, 4, 20, 0)],
    ['an executable', bytes(0x7f, 'ELF', 2, 1, 1, 0)],
    ['binary noise', bytes(0, 1, 2, 3, 0xfe, 0xff)],
    ['invalid UTF-8', bytes('abc', 0xc3, 0x28, 'def')],
    ['an empty read', bytes()],
  ] as const)('serves %s as a download', (_label, leading) => {
    expect(sniffFile(leading)).toEqual({ mediaType: 'application/octet-stream', kind: 'file' });
  });

  // A polyglot keeps the type its first bytes prove; it is served under that type with nosniff and a sandbox CSP.
  it('keeps the image type of a GIF that is also HTML, and bounds it by the size it claims', () => {
    expect(sniffFile(bytes('GIF89a', ...le16(10), ...le16(10), '<html><script>alert(1)</script>'))).toEqual({
      mediaType: 'image/gif',
      kind: 'image',
    });
    // `GIF89a<scr…` claims 29500 × 29283 pixels, past the cap: a download.
    expect(sniffFile(bytes('GIF89a<script>alert(1)</script>'))).toEqual({
      mediaType: 'application/octet-stream',
      kind: 'file',
    });
  });

  it('keeps a PDF that hides HTML a PDF, which is always a download', () => {
    expect(sniffFile(bytes('%PDF-1.4\n<html><script>alert(1)</script>'))).toEqual({
      mediaType: 'application/pdf',
      kind: 'pdf',
    });
  });

  // Threat model F13: the 50-megapixel rule, judged by the header alone.
  it.each([
    ['a PNG of 50 megapixels', png(10_000, 5_000), 'image'],
    ['a PNG just over', png(10_000, 5_001), 'file'],
    ['a GIF over', gif(65_535, 65_535), 'file'],
    ['a JPEG over', jpeg(10_000, 6_000), 'file'],
    ['a WebP over', webpExtended(16_383, 16_383), 'file'],
    ['a PNG claiming zero width', png(0, 100), 'file'],
  ] as const)('judges %s', (_label, leading, kind) => {
    expect(sniffFile(leading).kind).toBe(kind);
  });

  it('serves a JPEG whose frame header lies past the bytes read as a download', () => {
    const late = jpeg(800, 600, ATTACHMENT_SNIFF_BYTES);
    expect(imageDimensionsOf('jpeg', late.subarray(0, ATTACHMENT_SNIFF_BYTES))).toBeNull();
    expect(sniffFile(late)).toEqual({ mediaType: 'application/octet-stream', kind: 'file' });
  });

  it('reads no more than the sniff limit', () => {
    const text = new Uint8Array(ATTACHMENT_SNIFF_BYTES + 10).fill(0x61);
    text.set(new TextEncoder().encode('<html>'), ATTACHMENT_SNIFF_BYTES + 2);
    expect(sniffFile(text)).toEqual({ mediaType: 'text/plain', kind: 'text' });
  });

  it('keeps text whose read ends inside a multi-byte character', () => {
    const text = new Uint8Array(ATTACHMENT_SNIFF_BYTES).fill(0x61);
    // The first two bytes of "я" (d1 8f) at the very end: the read cut the character, the text is still text.
    text[ATTACHMENT_SNIFF_BYTES - 1] = 0xd1;
    expect(sniffFile(text)).toEqual({ mediaType: 'text/plain', kind: 'text' });
  });
});

describe('imageDimensionsOf', () => {
  it.each([
    ['png', png(3, 7)],
    ['gif', gif(3, 7)],
    ['jpeg', jpeg(3, 7)],
    ['webp', webpLossy(3, 7)],
    ['webp', webpLossless(3, 7)],
    ['webp', webpExtended(3, 7)],
  ] as const)('reads a %s header', (type, leading) => {
    expect(imageDimensionsOf(type, leading)).toEqual({ width: 3, height: 7 });
  });
});
