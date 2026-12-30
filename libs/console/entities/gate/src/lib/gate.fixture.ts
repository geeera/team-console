import type { GateDto, GateSourceStatusDto, ListedVerdictDto, VerdictListDto } from '@shared/contracts';

export const GATE_HEAD = 'c'.repeat(40);

export function gateFixture(over: Partial<GateDto> = {}): GateDto {
  return {
    passed: false,
    required: ['QA', 'REVIEW', 'SECURITY'],
    verdicts: { QA: { verdict: 'APPROVED', current: true, at: '2026-12-02T10:00:00.000Z' } },
    missing: ['REVIEW', 'SECURITY'],
    why: {
      QA: { required: true, why: 'code changed' },
      REVIEW: { required: true, why: 'code changed' },
      SECURITY: { required: true, why: 'auth/ touched' },
    },
    policy: null,
    ci: { state: 'pass' },
    base: 'dev',
    head_sha: GATE_HEAD,
    security_reasons: ['auth/login.ts'],
    source: 'console',
    gate_source: 'github',
    mergeable: 'unknown',
    draft: false,
    judged_at: '2026-12-02T10:00:00.000Z',
    base_sha: null,
    missing_codes: ['review-none', 'security-none'],
    security_codes: ['sensitive-path'],
    merge_blockers: ['off'],
    ...over,
  };
}

export function verdictFixture(over: Partial<ListedVerdictDto> = {}): ListedVerdictDto {
  return {
    id: '01M6YSNJ0000000000VD000001',
    number: 7,
    headSha: GATE_HEAD,
    role: 'qa',
    verdict: 'approved',
    body: 'Checked the flow.',
    bodySha256: 'a'.repeat(64),
    jobId: '01M6YSNJ0000000000JB000001',
    runnerId: '01M6YSNJ0000000000RN000001',
    roleKeyId: 1,
    issuedAt: '2026-12-02T10:00:00.000Z',
    createdAt: '2026-12-02T10:00:00.000Z',
    current: true,
    ...over,
  };
}

export function verdictListFixture(over: Partial<VerdictListDto> = {}): VerdictListDto {
  return { number: 7, headSha: GATE_HEAD, verdicts: [verdictFixture()], shadow: null, ...over };
}

export function gateSourceStatusFixture(over: Partial<GateSourceStatusDto> = {}): GateSourceStatusDto {
  return {
    gateSource: 'github',
    readiness: {
      ready: true,
      runners: [{ kind: 'runner', id: 'r1', name: 'mac-mini', missingRoles: [] }],
    },
    shadow: { since: '2026-11-20T10:00:00.000Z', mergedPrs: 12, days: 12, lastMismatch: null, met: true },
    evidence: {
      rehearsal: null,
      confirmedMerges: 0,
      hasSecurityMerge: false,
      hasSentBackMerge: false,
      met: false,
    },
    ...over,
  };
}
