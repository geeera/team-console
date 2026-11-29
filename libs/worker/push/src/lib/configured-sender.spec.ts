import { FakePushService, bytesOf } from '../testing';
import { encodeBase64Url } from './base64url';
import { configuredPushSender } from './configured-sender';
import { PushSender } from './send';

// #793 slice 3: the one way a background fan-out builds its sender — `null`, logged by setting name, when push is not
// set up; nothing else is read of the bindings.

async function vapidPair(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  const point = new Uint8Array([0x04, ...bytesOf(jwk.x ?? ''), ...bytesOf(jwk.y ?? '')]);
  return { publicKey: encodeBase64Url(point), privateKey: jwk.d ?? '' };
}

function capturing(): { logger: ConstructorParameters<typeof PushSender>[0]['logger'] & object; lines: unknown[] } {
  const lines: unknown[] = [];
  const push = (level: string) => (message: string, fields?: unknown) => {
    lines.push({ level, message, fields });
  };
  return { logger: { info: push('info'), warn: push('warn'), error: push('error') }, lines };
}

describe('configuredPushSender', () => {
  it('builds a sender from valid bindings and sends with it', async () => {
    const { publicKey, privateKey } = await vapidPair();
    const service = new FakePushService();
    const { logger, lines } = capturing();
    const sender = configuredPushSender(
      {
        ENVIRONMENT: 'production',
        VAPID_PUBLIC_KEY: publicKey,
        VAPID_PRIVATE_KEY: privateKey,
        VAPID_SUBJECT: 'https://example.invalid/console',
      },
      { fetch: service.fetch, logger },
    );
    expect(sender).toBeInstanceOf(PushSender);
    expect(lines).toEqual([]);
  });

  it('answers null and logs the unusable settings by name, never by value', async () => {
    const { publicKey } = await vapidPair();
    const { logger, lines } = capturing();
    const sender = configuredPushSender(
      {
        ENVIRONMENT: 'production',
        VAPID_PUBLIC_KEY: publicKey,
        VAPID_PRIVATE_KEY: 'not-a-key-SENTINEL',
        VAPID_SUBJECT: 'mailto:owner@example.invalid',
      },
      { fetch: new FakePushService().fetch, logger },
    );
    expect(sender).toBeNull();
    expect(lines).toEqual([
      { level: 'error', message: 'push misconfigured', fields: { invalid: ['privateKey', 'subject'] } },
    ]);
    expect(JSON.stringify(lines)).not.toContain('SENTINEL');
  });

  it('answers null for an environment the title prefix cannot name, and for a bad fake origin', async () => {
    const { publicKey, privateKey } = await vapidPair();
    const valid = {
      VAPID_PUBLIC_KEY: publicKey,
      VAPID_PRIVATE_KEY: privateKey,
      VAPID_SUBJECT: 'https://example.invalid/console',
    };
    const unknownEnvironment = capturing();
    expect(
      configuredPushSender(
        { ...valid, ENVIRONMENT: 'staging-ish' },
        { fetch: new FakePushService().fetch, logger: unknownEnvironment.logger },
      ),
    ).toBeNull();
    expect(unknownEnvironment.lines).toEqual([
      { level: 'error', message: 'push misconfigured', fields: { invalid: ['ENVIRONMENT'] } },
    ]);

    const badOrigin = capturing();
    expect(
      configuredPushSender(
        { ...valid, ENVIRONMENT: 'local', PUSH_FAKE_ORIGIN: 'https://evil.example' },
        { fetch: new FakePushService().fetch, logger: badOrigin.logger },
      ),
    ).toBeNull();
    expect(badOrigin.lines).toEqual([
      { level: 'error', message: 'push misconfigured', fields: { invalid: ['PUSH_FAKE_ORIGIN'] } },
    ]);
  });
});
