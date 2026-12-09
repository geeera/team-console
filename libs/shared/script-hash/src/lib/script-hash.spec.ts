import { scriptHashOf } from './script-hash.mjs';

describe('scriptHashOf', () => {
  it('names the sha256 of the exact script text as a quoted CSP source', () => {
    // sha256("") — a fixed vector, so the format cannot drift unnoticed.
    expect(scriptHashOf('')).toBe("'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='");
  });

  it('hashes the UTF-8 bytes, so any change of the text changes the hash', () => {
    expect(scriptHashOf('a')).not.toBe(scriptHashOf('a '));
    expect(scriptHashOf('héllo')).toMatch(/^'sha256-[A-Za-z0-9+/]{43}='$/);
  });
});
