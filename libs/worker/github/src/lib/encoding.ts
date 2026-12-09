/** Byte encodings the GitHub client's own payloads, the mock and the fakes share. */

export function base64Of(bytes: ArrayBuffer | Uint8Array): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** A 40-hex object name for fake trees and blobs: SHA-1 of a label, never a security primitive. */
export async function sha1Hex(label: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(label));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
