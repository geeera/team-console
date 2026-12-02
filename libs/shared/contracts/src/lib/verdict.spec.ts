import {
  VERDICT_BODY_MAX_BYTES,
  canonicalVerdictPayload,
  checkSubmitVerdictInput,
  isCanonicalVerdictText,
  isVerdictDto,
  isVerdictPayload,
  verdictPayloadOf,
  verdictPullRequestOf,
  verdictPullRequestRefOf,
  type VerdictDto,
  type VerdictPayload,
} from './verdict';

const PAYLOAD: VerdictPayload = {
  verdict: 'approved',
  v: 1,
  role: 'reviewer',
  pr: 'github:geeera/team-console#1102',
  nonce: 'AAECAwQFBgcICQoLDA0ODw',
  job_id: '01JF0000000000000000000000',
  issued_at: '2026-12-02T10:00:00.000Z',
  head_sha: '0123456789abcdef0123456789abcdef01234567',
  env: 'team-console:dev',
  // SHA-256 of "foo".
  body_sha256: '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae',
};

// The fixed vector the runner (S3) and the plugin (S4) are held to: these exact bytes are what is signed.
const CANONICAL =
  '{"body_sha256":"2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae","env":"team-console:dev",' +
  '"head_sha":"0123456789abcdef0123456789abcdef01234567","issued_at":"2026-12-02T10:00:00.000Z",' +
  '"job_id":"01JF0000000000000000000000","nonce":"AAECAwQFBgcICQoLDA0ODw","pr":"github:geeera/team-console#1102",' +
  '"role":"reviewer","v":1,"verdict":"approved"}';

// RFC 8037 appendix A.2's public key, and the signature its private half (A.1) makes over CANONICAL. Ed25519 is
// deterministic, so the vector is fixed; only the public half is in the repository.
const PUBLIC_JWK = { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' };
const SIGNATURE = 'J7JPM78ejc7gLaZMS_ewTG0CHWa3gzMZ_npcKzJHP8hjqG7rY2qAxFQGaBWgZidF6BcHp5GhckbxYnre51lNAw';

function base64urlBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

describe('canonicalVerdictPayload', () => {
  it('writes the members in name order with no whitespace, whatever order the object has', () => {
    expect(canonicalVerdictPayload(PAYLOAD)).toBe(CANONICAL);
    const reordered = Object.fromEntries(Object.entries(PAYLOAD).reverse()) as unknown as VerdictPayload;
    expect(canonicalVerdictPayload(reordered)).toBe(CANONICAL);
  });

  it('is the text an Ed25519 signature is verified against: base64url(Ed25519(UTF-8 bytes))', async () => {
    const key = await crypto.subtle.importKey('jwk', PUBLIC_JWK, { name: 'Ed25519' }, false, ['verify']);
    const bytes = new TextEncoder().encode(canonicalVerdictPayload(PAYLOAD));
    expect(await crypto.subtle.verify('Ed25519', key, base64urlBytes(SIGNATURE), bytes)).toBe(true);
    const changed = new TextEncoder().encode(
      canonicalVerdictPayload({ ...PAYLOAD, verdict: 'changes-requested' }),
    );
    expect(await crypto.subtle.verify('Ed25519', key, base64urlBytes(SIGNATURE), changed)).toBe(false);
  });

  it('round-trips through verdictPayloadOf', () => {
    const parsed = verdictPayloadOf(CANONICAL);
    expect(parsed).toEqual(PAYLOAD);
    expect(parsed !== null && isCanonicalVerdictText(CANONICAL, parsed)).toBe(true);
  });

  it('tells a re-serialised payload from the canonical text', () => {
    const pretty = JSON.stringify(PAYLOAD, null, 1);
    const parsed = verdictPayloadOf(pretty);
    expect(parsed).toEqual(PAYLOAD);
    expect(parsed !== null && isCanonicalVerdictText(pretty, parsed)).toBe(false);
    const escaped = CANONICAL.replace('"approved"', '"appr\\u006fved"');
    const reparsed = verdictPayloadOf(escaped);
    expect(reparsed !== null && isCanonicalVerdictText(escaped, reparsed)).toBe(false);
  });
});

describe('isVerdictPayload', () => {
  it('takes exactly the ADR members', () => {
    expect(isVerdictPayload(PAYLOAD)).toBe(true);
    expect(isVerdictPayload({ ...PAYLOAD, extra: 1 })).toBe(false);
    const { nonce: _nonce, ...missing } = PAYLOAD;
    expect(isVerdictPayload(missing)).toBe(false);
  });

  it.each<[string, Partial<Record<keyof VerdictPayload, unknown>>]>([
    ['a verdict outside the enum', { verdict: 'approve' }],
    ['a role that does not review', { role: 'dev' }],
    ['another version', { v: 2 }],
    ['a string version', { v: '1' }],
    ['an upper-case body hash', { body_sha256: PAYLOAD.body_sha256.toUpperCase() }],
    ['a short head', { head_sha: 'abc123' }],
    ['a nonce of another length', { nonce: 'AAECAwQFBgcICQoLDA0O' }],
    ['an instant without milliseconds', { issued_at: '2026-12-02T10:00:00Z' }],
    ['an instant with an offset', { issued_at: '2026-12-02T10:00:00.000+02:00' }],
    ['a job id that is no ULID', { job_id: 'job-1' }],
    ['an audience of another product', { env: 'other:dev' }],
    ['a pr without provider', { pr: 'geeera/team-console#1' }],
    ['a pr with a path in the repository', { pr: 'github:geeera/team-console/x#1' }],
    ['a pr number of zero', { pr: 'github:geeera/team-console#0' }],
  ])('refuses %s', (_label, change) => {
    expect(isVerdictPayload({ ...PAYLOAD, ...change })).toBe(false);
  });
});

describe('verdictPayloadOf', () => {
  it.each(['', 'null', '[]', '{', '"x"', CANONICAL + ' '.repeat(2000)])('answers null for %j', (text) => {
    expect(verdictPayloadOf(text)).toBeNull();
  });
});

describe('the pr member', () => {
  it('names a repository and a number', () => {
    expect(verdictPullRequestRefOf('geeera/team-console', 1102)).toBe(PAYLOAD.pr);
    expect(verdictPullRequestOf(PAYLOAD.pr)).toEqual({ repo: 'geeera/team-console', number: 1102 });
    expect(verdictPullRequestOf('github:../x#1')).toBeNull();
  });
});

describe('checkSubmitVerdictInput', () => {
  const input = { payload: CANONICAL, signature: SIGNATURE, roleKeyId: 7, body: 'foo' };

  it('takes a submission and hands back its parsed payload', () => {
    expect(checkSubmitVerdictInput(input)).toEqual({ ok: true, value: { ...input, parsed: PAYLOAD } });
  });

  it.each<[string, unknown, string]>([
    ['another member', { ...input, verdict: 'approved' }, 'body'],
    ['a payload object instead of the signed text', { ...input, payload: PAYLOAD }, 'payload'],
    ['a payload that is not one', { ...input, payload: '{"v":1}' }, 'payload'],
    ['a signature of the wrong length', { ...input, signature: SIGNATURE.slice(1) }, 'signature'],
    ['a body over the byte bound', { ...input, body: 'é'.repeat(VERDICT_BODY_MAX_BYTES / 2 + 1) }, 'body'],
    ['no body', { payload: CANONICAL, signature: SIGNATURE, roleKeyId: 7 }, 'body'],
    ['no key id', { payload: CANONICAL, signature: SIGNATURE, body: 'foo' }, 'roleKeyId'],
    ['a key id of zero', { ...input, roleKeyId: 0 }, 'roleKeyId'],
    ['a key id as text', { ...input, roleKeyId: '7' }, 'roleKeyId'],
  ])('refuses %s', (_label, body, field) => {
    const result = checkSubmitVerdictInput(body);
    expect(result.ok).toBe(false);
    expect(result.ok ? null : result.field).toBe(field);
  });

  it('takes a body of exactly the bound', () => {
    expect(checkSubmitVerdictInput({ ...input, body: 'x'.repeat(VERDICT_BODY_MAX_BYTES) }).ok).toBe(true);
  });
});

describe('isVerdictDto', () => {
  const dto: VerdictDto = {
    id: '01JF0000000000000000000001',
    number: 1102,
    headSha: PAYLOAD.head_sha,
    role: 'qa',
    verdict: 'changes-requested',
    body: 'foo',
    bodySha256: PAYLOAD.body_sha256,
    jobId: PAYLOAD.job_id,
    runnerId: '01JF0000000000000000000002',
    roleKeyId: 3,
    issuedAt: PAYLOAD.issued_at,
    createdAt: PAYLOAD.issued_at,
  };

  it('narrows a verdict as the API answers it', () => {
    expect(isVerdictDto(dto)).toBe(true);
    expect(isVerdictDto({ ...dto, verdict: 'approve' })).toBe(false);
    expect(isVerdictDto({ ...dto, roleKeyId: '3' })).toBe(false);
    expect(isVerdictDto({ ...dto, roleKeyId: 0 })).toBe(false);
  });
});
