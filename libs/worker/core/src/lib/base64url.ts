const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** RFC 4648 §5 base64url without padding: what JWKs, signatures and opaque tokens use. */
export function base64urlOf(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The bytes of unpadded base64url text, or `null` for anything outside the alphabet or of an impossible length.
 * Lenient about the spare bits of the last character, as `atob` is: a caller that needs one spelling per value
 * compares `base64urlOf(bytes)` with the text.
 */
export function bytesOfBase64url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!BASE64URL.test(text) || text.length % 4 === 1) {
    return null;
  }
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
