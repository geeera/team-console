import { base64urlOf, bytesOfBase64url } from './base64url';

describe('base64url', () => {
  it('encodes without padding and with the URL alphabet', () => {
    expect(base64urlOf(new Uint8Array([0xfb, 0xff]))).toBe('-_8');
    expect(base64urlOf(new Uint8Array([]))).toBe('');
  });

  it('round-trips bytes of every length', () => {
    for (let length = 0; length < 40; length += 1) {
      const bytes = crypto.getRandomValues(new Uint8Array(length));
      expect(bytesOfBase64url(base64urlOf(bytes))).toEqual(bytes);
    }
  });

  it.each(['a+b', 'a/b', 'ab==', 'a b', 'abcde'])('refuses %j', (text) => {
    expect(bytesOfBase64url(text)).toBeNull();
  });

  it('decodes a spelling with spare bits set, which re-encodes to another text', () => {
    const bytes = bytesOfBase64url('-_9');
    expect(bytes).toEqual(new Uint8Array([0xfb, 0xff]));
    expect(base64urlOf(bytes ?? new Uint8Array())).not.toBe('-_9');
  });
});
