import { encodeBase64Url } from '../lib/base64url';
import type { VapidConfig } from '../lib/vapid';
import { bytesOf } from './receiver';

/**
 * A VAPID identity for one test run: a P-256 pair generated here and never written anywhere, with an `https:` subject
 * as the threat model requires (row 4). Specs of the sender, the configured sender and the notice service share it.
 */
export async function testVapidConfig(
  subject = 'https://github.com/geeera/team-console',
): Promise<VapidConfig> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  const point = new Uint8Array([0x04, ...bytesOf(jwk.x ?? ''), ...bytesOf(jwk.y ?? '')]);
  return { publicKey: encodeBase64Url(point), privateKey: jwk.d ?? '', subject };
}
