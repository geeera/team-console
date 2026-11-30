/** Crockford's base32, the ULID alphabet (no I, L, O, U). */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The 48-bit time as ten characters, least significant last (the ULID layout: two spare bits in the first). */
function timePart(now: number): string {
  let out = '';
  let rest = now;
  for (let index = 0; index < 10; index += 1) {
    out = ALPHABET[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

/** Ten random bytes as sixteen characters, five bits each. */
function randomPart(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = ((value << 8) | byte) >>> 0;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
      value &= (1 << bits) - 1;
    }
  }
  return out;
}

/**
 * The idempotency key of one send (ADR 0011 decision 6): a ULID minted when the send starts and kept across Retry,
 * so a double tap, a retried request or a reconnect stores one row. Time in the first 10 characters, 80 random
 * bits after them, 26 characters of `isChatClientKey`'s alphabet.
 */
export function newChatClientKey(now = Date.now(), random: () => Uint8Array = randomBytes): string {
  return `${timePart(now)}${randomPart(random())}`;
}

function randomBytes(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(10));
}
