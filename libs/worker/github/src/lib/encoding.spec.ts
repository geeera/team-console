import { base64Of, sha1Hex } from './encoding';

describe('base64Of', () => {
  it('encodes bytes above ASCII, from a view or its buffer', () => {
    const bytes = new Uint8Array([0, 127, 128, 255]);
    expect(base64Of(bytes)).toBe('AH+A/w==');
    expect(base64Of(bytes.buffer)).toBe('AH+A/w==');
  });

  it('encodes only the bytes a subarray views', () => {
    expect(base64Of(new TextEncoder().encode('xabcx').subarray(1, 4))).toBe('YWJj');
  });
});

describe('sha1Hex', () => {
  it('is the 40-hex SHA-1 of the label', async () => {
    expect(await sha1Hex('abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
  });
});
