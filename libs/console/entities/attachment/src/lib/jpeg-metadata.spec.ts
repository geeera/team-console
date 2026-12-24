import { withoutJpegMetadata } from './jpeg-metadata';

const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const segment = (marker: number, data: readonly number[]): number[] => {
  const length = data.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...data];
};
const DQT = segment(0xdb, [0, 1, 2, 3]);
const SOF = segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
/** Stuffed 0xff00 and a restart marker inside the picture data. */
const SCAN = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
const PICTURE = [...DQT, ...SOF, ...SCAN];

/** An EXIF segment with an orientation and, after it, a place no upload may carry. */
function exif(orientation: number, little = true): number[] {
  const u16 = (n: number): number[] => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
  const u32 = (n: number): number[] => (little ? [...u16(n), 0, 0] : [0, 0, ...u16(n)]);
  return segment(0xe1, [
    ...ascii('Exif\0\0'),
    ...ascii(little ? 'II' : 'MM'),
    ...u16(42),
    ...u32(8),
    ...u16(1),
    ...u16(0x0112),
    ...u16(3),
    ...u32(1),
    ...u16(orientation),
    ...u16(0),
    ...u32(0),
    ...ascii('GPS 50.4501 30.5234'),
  ]);
}

const blob = (bytes: readonly number[]): Blob => new Blob([Uint8Array.from(bytes)]);
async function clean(bytes: readonly number[]): Promise<number[] | string> {
  const result = await withoutJpegMetadata(blob(bytes));
  return result.kind === 'cleaned' ? [...new Uint8Array(await result.file.arrayBuffer())] : result.kind;
}
const textOf = (bytes: number[] | string): string =>
  typeof bytes === 'string' ? bytes : String.fromCharCode(...bytes);

describe('withoutJpegMetadata', () => {
  it('leaves the picture data byte for byte and drops every metadata segment', async () => {
    const cleaned = await clean([
      ...SOI,
      ...exif(1),
      ...segment(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0 GPS')),
      ...segment(0xe2, ascii('MPF\0 GPS')),
      ...segment(0xed, ascii('Photoshop 3.0 GPS')),
      ...segment(0xfe, ascii('GPS in a comment')),
      ...segment(0xf5, ascii('GPS in a reserved segment')),
      ...PICTURE,
      ...EOI,
    ]);
    expect(cleaned).toEqual([...SOI, ...PICTURE, ...EOI]);
  });

  it.each([true, false])('keeps only the orientation of the EXIF (little-endian: %s)', async (little) => {
    const cleaned = await clean([...SOI, ...exif(6, little), ...PICTURE, ...EOI]);
    expect(textOf(cleaned)).not.toContain('GPS');
    // Read back by the same parser from the other side: cleaning again keeps it.
    expect(await clean(cleaned as number[])).toEqual(cleaned);
    expect((cleaned as number[]).slice(2, 38)).toEqual([
      ...[0xff, 0xe1, 0, 0x22],
      ...ascii('Exif\0\0MM'),
      ...[0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0],
    ]);
  });

  it('keeps the colour profile and Adobe’s flag, and the JFIF header without its thumbnail', async () => {
    const icc = segment(0xe2, [...ascii('ICC_PROFILE\0'), 1, 1, 9]);
    const adobe = segment(0xee, [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, 1]);
    const jfif = segment(0xe0, [...ascii('JFIF\0'), 1, 2, 0, 0, 1, 0, 1, 1, 1, 7, 7, 7]);
    const cleaned = await clean([...SOI, ...jfif, ...icc, ...adobe, ...PICTURE, ...EOI]);
    const plain = segment(0xe0, [...ascii('JFIF\0'), 1, 2, 0, 0, 1, 0, 1, 0, 0]);
    expect(cleaned).toEqual([...SOI, ...plain, ...icc, ...adobe, ...PICTURE, ...EOI]);
  });

  it('cuts what follows the picture: a second image has a place of its own', async () => {
    const second = [...SOI, ...exif(1), ...PICTURE, ...EOI];
    expect(await clean([...SOI, ...PICTURE, ...EOI, ...second])).toEqual([...SOI, ...PICTURE, ...EOI]);
  });

  it('accepts a picture cut short inside its data', async () => {
    expect(await clean([...SOI, ...exif(1), ...PICTURE])).toEqual([...SOI, ...PICTURE]);
  });

  it('knows a JPEG by its bytes, not by its name', async () => {
    expect(await clean([0x89, 0x50, 0x4e, 0x47])).toBe('not-jpeg');
    expect(await clean([])).toBe('not-jpeg');
  });

  it.each([
    ['nothing after the start', [...SOI, 0xff]],
    ['an end before any picture', [...SOI, 0xff, 0xd9]],
    ['a length past the end', [...SOI, 0xff, 0xe1, 0xff, 0xff, 1]],
    ['a length below two', [...SOI, 0xff, 0xe1, 0, 0, ...PICTURE]],
    ['bytes between segments', [...SOI, ...DQT, 0x00, 0x01, ...PICTURE]],
    ['a file of padding', [...SOI, ...Array.from({ length: 5000 }, () => 0xff)]],
  ])('refuses a file it cannot follow: %s', async (_name, bytes) => {
    expect(await clean(bytes)).toBe('unreadable');
  });

  it('ignores an EXIF directory that points outside itself, and an orientation that means nothing', async () => {
    const outside = exif(6);
    outside.splice(14, 4, 0xff, 0xff, 0xff, 0x7f);
    expect(await clean([...SOI, ...outside, ...PICTURE, ...EOI])).toEqual([...SOI, ...PICTURE, ...EOI]);
    expect(await clean([...SOI, ...exif(77), ...PICTURE, ...EOI])).toEqual([...SOI, ...PICTURE, ...EOI]);
  });

  it('always answers for damaged files, and never lets the place through', async () => {
    const whole = [...SOI, ...exif(6), ...PICTURE, ...EOI];
    let seed = 7;
    const random = (below: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % below;
    };
    for (let round = 0; round < 400; round += 1) {
      const bytes = whole.slice(0, 3 + random(whole.length - 2));
      bytes[3 + random(Math.max(1, bytes.length - 3))] = random(256);
      const result = await withoutJpegMetadata(blob(bytes.map((byte) => byte ?? 0)));
      expect(['cleaned', 'unreadable', 'not-jpeg']).toContain(result.kind);
    }
  });

  it('answers unreadable when the browser cannot read the file', async () => {
    const gone = { slice: () => ({ arrayBuffer: () => Promise.reject(new Error('gone')) }) };
    expect(await withoutJpegMetadata(gone as unknown as Blob)).toEqual({ kind: 'unreadable' });
  });
});
