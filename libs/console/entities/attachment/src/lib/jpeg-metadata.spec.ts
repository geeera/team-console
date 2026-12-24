import { JPEG_CLEAN_MAX_BYTES, withoutJpegMetadata } from './jpeg-metadata';

const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const segment = (marker: number, data: readonly number[]): number[] => {
  const length = data.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...data];
};
/** One quantisation table of 64 bytes, one Huffman table of one symbol. */
const DQT = segment(0xdb, [0, ...Array.from({ length: 64 }, () => 1)]);
const DHT = segment(0xc4, [0, 1, ...Array.from({ length: 15 }, () => 0), 0]);
const SOF = segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
/** Stuffed 0xff00 and a restart marker inside the picture data. */
const SCAN = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
const PICTURE = [...DQT, ...SOF, ...DHT, ...SCAN];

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

const textIn = async (file: Blob): Promise<string> => textOf([...new Uint8Array(await file.arrayBuffer())]);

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
    const flag = [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, 1];
    const adobe = segment(0xee, flag);
    const adobeWithMore = segment(0xee, [...flag, ...ascii('GPS 50.4501 30.5234')]);
    const jfif = segment(0xe0, [...ascii('JFIF\0'), 1, 2, 0, 0, 1, 0, 1, 1, 1, 7, 7, 7]);
    const cleaned = await clean([...SOI, ...jfif, ...icc, ...adobeWithMore, ...PICTURE, ...EOI]);
    const plain = segment(0xe0, [...ascii('JFIF\0'), 1, 2, 0, 0, 1, 0, 1, 0, 0]);
    expect(cleaned).toEqual([...SOI, ...plain, ...icc, ...adobe, ...PICTURE, ...EOI]);
  });

  it('cuts what follows the picture: a second image has a place of its own', async () => {
    const second = [...SOI, ...exif(1), ...PICTURE, ...EOI];
    expect(await clean([...SOI, ...PICTURE, ...EOI, ...second])).toEqual([...SOI, ...PICTURE, ...EOI]);
  });

  it('refuses a picture whose data has no end marker: whatever was appended would pass for picture data', async () => {
    expect(await clean([...SOI, ...PICTURE])).toBe('unreadable');
    expect(await clean([...SOI, ...PICTURE, ...ascii('GPS 50.4501 30.5234')])).toBe('unreadable');
    expect(await clean([...SOI, ...PICTURE, ...ascii('<x:xmpmeta>GPS</x:xmpmeta>'), 0xff])).toBe(
      'unreadable',
    );
  });

  it('refuses a table or header segment that carries more than its own data', async () => {
    const more = ascii('GPS 50.4501 30.5234');
    const grown = (whole: number[]): number[] => segment(whole[1] ?? 0, [...whole.slice(4), ...more]);
    for (const bytes of [
      [...grown(DQT), ...PICTURE],
      [...DQT, ...grown(SOF), ...SCAN],
      [...grown(DHT), ...PICTURE],
      [...segment(0xdd, [0, 8, ...more]), ...PICTURE],
      [...segment(0xc8, more), ...PICTURE],
      [...DQT, ...SOF, ...segment(0xda, [1, 1, 0, 0, 63, 0, ...more]), 0x12],
    ]) {
      expect(await clean([...SOI, ...bytes, ...EOI])).toBe('unreadable');
    }
  });

  it('does not read a JPEG over the limit into memory', async () => {
    const arrayBuffer = vi.fn();
    const head = Uint8Array.from([0xff, 0xd8, 0xff]).buffer;
    const big = {
      size: JPEG_CLEAN_MAX_BYTES + 1,
      slice: () => ({ arrayBuffer: () => Promise.resolve(head) }),
      arrayBuffer,
    };
    expect(await withoutJpegMetadata(big as unknown as Blob)).toEqual({ kind: 'too-large' });
    expect(arrayBuffer).not.toHaveBeenCalled();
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
      expect(result.kind === 'cleaned' ? await textIn(result.file) : '').not.toContain('GPS');
    }
  });

  it('lets no place through whichever marker or length byte of the EXIF is damaged', async () => {
    const whole = [...SOI, ...exif(6), ...PICTURE, ...EOI];
    let cleaned = 0;
    for (const at of [3, 4, 5]) {
      for (let value = 0; value < 256; value += 1) {
        const result = await withoutJpegMetadata(
          blob(whole.map((byte, index) => (index === at ? value : byte))),
        );
        cleaned += result.kind === 'cleaned' ? 1 : 0;
        expect(result.kind === 'cleaned' ? await textIn(result.file) : '').not.toContain('GPS');
      }
    }
    expect(cleaned).toBeGreaterThan(0);
  });

  it('answers unreadable when the browser cannot read the file', async () => {
    const gone = { slice: () => ({ arrayBuffer: () => Promise.reject(new Error('gone')) }) };
    expect(await withoutJpegMetadata(gone as unknown as Blob)).toEqual({ kind: 'unreadable' });
  });
});
