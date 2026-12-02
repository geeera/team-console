import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { checkSubmitVerdictInput, isCanonicalVerdictText, verdictPayloadOf } from '@shared/contracts';
import { JOB_ID, OTHER_JOB_ID } from '../testing/fake-console';
import type { RegisteredEntry, RegisteredJob } from './job-registry';
import { signVerdict, type KeyAgentDeps } from './key-agent';

const HEAD = 'a'.repeat(40);
const BODY_SHA = createHash('sha256').update('looks good', 'utf8').digest('hex');
const { privateKey } = generateKeyPairSync('ed25519');
const AT = new Date('2026-12-02T12:00:00.000Z');
const deps: KeyAgentDeps = { audience: 'team-console:dev', now: () => AT, nonce: () => Buffer.alloc(16, 7) };

const reviewJob = (overrides: Partial<RegisteredJob> = {}): RegisteredJob => ({
  id: JOB_ID,
  projectSlug: 'team-console',
  kind: 'review',
  role: 'reviewer',
  review: { pr: 42, head_sha: HEAD, role: 'reviewer' },
  ...overrides,
});

const entryOf = (
  job: RegisteredJob = reviewJob(),
  signing: RegisteredEntry['signing'] = {
    key: { id: 7, role: 'reviewer', privateKey },
    repo: 'geeera/team-console',
  },
): RegisteredEntry => ({ job, signing });

const request = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  jobToken: 'tcj_x',
  pr: 'github:geeera/team-console#42',
  head_sha: HEAD,
  verdict: 'approved',
  body_sha256: BODY_SHA,
  ...overrides,
});

describe('key agent: /ops/sign-verdict (#1104)', () => {
  it('signs the canonical payload with the job’s role key, the identity members filled by the runner', () => {
    const entry = entryOf();
    const outcome = signVerdict(entry, entry, request(), deps);
    if (!outcome.ok) {
      throw new Error(`refused: ${outcome.reason}`);
    }
    const parsed = verdictPayloadOf(outcome.answer.payload);
    expect(parsed).toEqual({
      body_sha256: BODY_SHA,
      env: 'team-console:dev',
      head_sha: HEAD,
      issued_at: '2026-12-02T12:00:00.000Z',
      job_id: JOB_ID,
      nonce: Buffer.alloc(16, 7).toString('base64url'),
      pr: 'github:geeera/team-console#42',
      role: 'reviewer',
      v: 1,
      verdict: 'approved',
    });
    expect(parsed === null ? false : isCanonicalVerdictText(outcome.answer.payload, parsed)).toBe(true);
    expect(outcome.answer.roleKeyId).toBe(7);
    expect(
      verify(
        null,
        Buffer.from(outcome.answer.payload, 'utf8'),
        createPublicKey(privateKey),
        Buffer.from(outcome.answer.signature, 'base64url'),
      ),
    ).toBe(true);
    // What the job submits passes the console's own shape check.
    expect(checkSubmitVerdictInput({ ...outcome.answer, body: 'looks good' }).ok).toBe(true);
  });

  it('draws a fresh 128-bit nonce for every signature', () => {
    const entry = entryOf();
    const live: KeyAgentDeps = { audience: deps.audience, now: deps.now };
    const nonces = [1, 2, 3].map(() => {
      const outcome = signVerdict(entry, entry, request(), live);
      return outcome.ok ? verdictPayloadOf(outcome.answer.payload)?.nonce : null;
    });
    expect(new Set(nonces).size).toBe(3);
    expect(nonces.every((nonce) => typeof nonce === 'string' && nonce.length === 22)).toBe(true);
  });

  it('ignores identity members a job sends: the request is exactly the five members', () => {
    const entry = entryOf();
    for (const extra of [
      { role: 'security' },
      { env: 'team-console:production' },
      { job_id: OTHER_JOB_ID },
    ]) {
      expect(signVerdict(entry, entry, request(extra), deps)).toEqual({
        ok: false,
        status: 422,
        reason: 'verdict-invalid',
      });
    }
  });

  it.each([
    [
      'a missing member',
      (() => {
        const { verdict: _dropped, ...rest } = request();
        return rest;
      })(),
      422,
      'verdict-invalid',
    ],
    ['a verdict outside the enum', request({ verdict: 'APPROVED' }), 422, 'verdict-invalid'],
    ['a verdict parsed out of text', request({ verdict: 'QA: approved' }), 422, 'verdict-invalid'],
    ['a body hash that is not hex SHA-256', request({ body_sha256: 'x'.repeat(64) }), 422, 'verdict-invalid'],
    ['a pr that is not a ref', request({ pr: 42 }), 422, 'verdict-invalid'],
    ['a short head', request({ head_sha: 'abc' }), 422, 'verdict-invalid'],
    ['another pull request', request({ pr: 'github:geeera/team-console#43' }), 409, 'verdict-binding'],
    ['another repository', request({ pr: 'github:evil/team-console#42' }), 409, 'verdict-binding'],
    ['another head', request({ head_sha: 'b'.repeat(40) }), 409, 'verdict-binding'],
  ])('refuses %s', (_name, input, status, reason) => {
    const entry = entryOf();
    expect(signVerdict(entry, entry, input, deps)).toEqual({ ok: false, status, reason });
  });

  it('refuses a body token that is not this job’s (unknown or another job’s)', () => {
    const entry = entryOf();
    const other = entryOf(reviewJob({ id: OTHER_JOB_ID }));
    expect(signVerdict(entry, null, request(), deps)).toMatchObject({ reason: 'verdict-token', status: 401 });
    expect(signVerdict(entry, other, request(), deps)).toMatchObject({
      reason: 'verdict-token',
      status: 401,
    });
  });

  it('refuses a job of another kind: a dev job never signs', () => {
    const dev = entryOf(reviewJob({ kind: 'slot-dev', role: 'dev', review: null }), null);
    expect(signVerdict(dev, dev, request(), deps)).toEqual({
      ok: false,
      status: 403,
      reason: 'verdict-kind',
    });
    const noTarget = entryOf(reviewJob({ review: null }));
    expect(signVerdict(noTarget, noTarget, request(), deps)).toMatchObject({ reason: 'verdict-kind' });
  });

  it('refuses a role that is not the claim’s, and a key of another role', () => {
    const wrongJobRole = entryOf(reviewJob({ role: 'security' }));
    expect(signVerdict(wrongJobRole, wrongJobRole, request(), deps)).toMatchObject({
      status: 403,
      reason: 'verdict-role',
    });
    const wrongKey = entryOf(reviewJob(), { key: { id: 8, role: 'qa', privateKey }, repo: null });
    expect(signVerdict(wrongKey, wrongKey, request(), deps)).toMatchObject({ reason: 'verdict-role' });
  });

  it('refuses with 503 when the job has no role key ready', () => {
    const entry = entryOf(reviewJob(), null);
    expect(signVerdict(entry, entry, request(), deps)).toEqual({
      ok: false,
      status: 503,
      reason: 'role-key-unavailable',
    });
  });

  it('binds the number and head only when the upstream names no GitHub repository', () => {
    const entry = entryOf(reviewJob(), { key: { id: 7, role: 'reviewer', privateKey }, repo: null });
    expect(signVerdict(entry, entry, request({ pr: 'github:geeera/other#42' }), deps).ok).toBe(true);
    expect(signVerdict(entry, entry, request({ pr: 'github:geeera/other#41' }), deps)).toMatchObject({
      reason: 'verdict-binding',
    });
  });

  it('compares the repository as GitHub does, without case', () => {
    const entry = entryOf();
    expect(signVerdict(entry, entry, request({ pr: 'github:Geeera/Team-Console#42' }), deps).ok).toBe(true);
  });
});
