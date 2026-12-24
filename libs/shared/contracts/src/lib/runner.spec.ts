import { isRunnerPolicy, isRunnerPolicyDto } from './job';
import {
  RUNNER_PAUSE_MAX_SECONDS,
  checkPauseRunnerInput,
  checkRegisterRoleKeyInput,
  ed25519JwkThumbprintOf,
  compareRunnerVersions,
  effectiveRunnerVersionOf,
  enrolCommandOf,
  isEnrolmentCodeDto,
  isEnrolmentId,
  isPendingEnrolmentDto,
  isRunnerDto,
  isRunnerLastCheckDto,
  isRoleKeyDto,
  isRunnerListDto,
  isRunnerSelfDto,
  isRunnerScopeFixed,
  isRunnerVersionBelow,
  runnerReleaseChannelOf,
  runnerTakesSubscription,
  type RunnerDto,
} from './runner';

const RUNNER_ID = '01M6YSNJ000000000000000R01';
const OTHER_ID = '01M6YSNJ000000000000000R02';

const RUNNER: RunnerDto = {
  id: RUNNER_ID,
  name: 'Mac',
  isolation: 'user',
  hosted: false,
  version: '0.1.0',
  pinnedVersion: null,
  host: { os: 'darwin', arch: 'arm64', hostname: 'mac.local' },
  capabilities: { local: true, maxConcurrency: 1 },
  projectScope: 'selected',
  allowedProjects: ['team-console'],
  servedProjects: [{ slug: 'team-console', accessSource: 'subscription', fit: true }],
  enrolledAt: '2026-11-10T00:00:00.000Z',
  lastSeenAt: null,
  lastSeenCountry: null,
  online: false,
  suspect: null,
  revokedAt: null,
  belowMinimum: false,
  enrolledByYou: false,
  enrolledByName: null,
  pause: null,
  enroller: 'recorded',
  canWiden: true,
  unattributedProjects: 0,
};

describe('effectiveRunnerVersionOf (#1552)', () => {
  it('reads a runner that declares the smoke check as at least 0.2.0, whatever enrolment stored', () => {
    expect(effectiveRunnerVersionOf('0.1.0', { checks: ['smoke'] })).toBe('0.2.0');
    expect(effectiveRunnerVersionOf('0.2.0-rc.1', { checks: ['smoke'] })).toBe('0.2.0');
  });

  it('keeps the stored version without the declaration, at or above 0.2.0, or when it is not SemVer', () => {
    expect(effectiveRunnerVersionOf('0.1.0', {})).toBe('0.1.0');
    expect(effectiveRunnerVersionOf('0.1.0', { checks: [] })).toBe('0.1.0');
    expect(effectiveRunnerVersionOf('0.3.1', { checks: ['smoke'] })).toBe('0.3.1');
    expect(effectiveRunnerVersionOf('0.2.0', { checks: ['smoke'] })).toBe('0.2.0');
    expect(effectiveRunnerVersionOf('dev', { checks: ['smoke'] })).toBe('dev');
  });
});

describe('runnerReleaseChannelOf', () => {
  it.each([
    ['1.0.0', 'stable'],
    ['1.0.0+build.7', 'stable'],
    ['1.0.0-rc.1', 'prerelease'],
    ['0.3.0-alpha.1+build', 'prerelease'],
    ['main', null],
    ['v1.0.0', null],
  ])('puts %s on the %s channel', (version, channel) => {
    expect(runnerReleaseChannelOf(version)).toBe(channel);
  });
});

describe('compareRunnerVersions', () => {
  it.each([
    ['1.0.0', '1.0.0', 0],
    ['1.0.0', '1.0.1', -1],
    ['1.10.0', '1.9.0', 1],
    ['2.0.0', '10.0.0', -1],
    ['1.0.0-rc.1', '1.0.0', -1],
    ['1.0.0-alpha', '1.0.0-alpha.1', -1],
    ['1.0.0-alpha.1', '1.0.0-alpha.beta', -1],
    ['1.0.0-beta.2', '1.0.0-beta.11', -1],
    ['1.0.0-rc.1', '1.0.0-beta', 1],
    ['1.0.0+build.7', '1.0.0', 0],
  ])('orders %s against %s as SemVer 2.0.0 does', (a, b, order) => {
    expect(compareRunnerVersions(a, b)).toBe(order);
  });

  it.each(['main', '1.0', '01.0.0', 'v1.0.0', ''])('cannot compare %j', (label) => {
    expect(compareRunnerVersions(label, '1.0.0')).toBeNull();
    expect(compareRunnerVersions('1.0.0', label)).toBeNull();
  });
});

describe('isRunnerVersionBelow', () => {
  it('flags nothing while no minimum is set', () => {
    expect(isRunnerVersionBelow('0.0.1', null)).toBe(false);
    expect(isRunnerVersionBelow('main', null)).toBe(false);
  });

  it('flags a lower version, not an equal or higher one', () => {
    expect(isRunnerVersionBelow('0.1.9', '0.2.0')).toBe(true);
    expect(isRunnerVersionBelow('0.2.0', '0.2.0')).toBe(false);
    expect(isRunnerVersionBelow('0.3.0-rc.1', '0.2.0')).toBe(false);
  });

  it('flags a label it cannot compare, since it cannot be shown to meet the minimum', () => {
    expect(isRunnerVersionBelow('main', '0.2.0')).toBe(true);
  });
});

describe('enrolCommandOf', () => {
  const code = `tce_${'A'.repeat(43)}`;

  it('builds the one command to paste, the code in its environment and never in argv (#582)', () => {
    expect(enrolCommandOf({ apiUrl: 'https://console.example.dev', code })).toBe(
      `TC_ENROL_CODE=${code} team-console-runner enrol --url https://console.example.dev`,
    );
    expect(enrolCommandOf({ apiUrl: 'http://localhost:8787', code })).toMatch(
      / --url http:\/\/localhost:8787$/,
    );
    expect(enrolCommandOf({ apiUrl: 'https://console.example.dev', code })).not.toContain('--code');
  });

  it.each([
    ['a URL with a path', { apiUrl: 'https://x.dev/path', code }],
    ['a URL with a shell metacharacter', { apiUrl: 'https://x.dev;rm -rf ~', code }],
    ['a non-http URL', { apiUrl: 'file:///etc', code }],
    ['a code with a space', { apiUrl: 'https://x.dev', code: 'tce_abc def' }],
    ['a code with a quote', { apiUrl: 'https://x.dev', code: `tce_${'A'.repeat(20)}'` }],
    ['a code with command substitution', { apiUrl: 'https://x.dev', code: 'tce_$(whoami)AAAAAAAAAAAAAA' }],
  ])('offers nothing for %s', (_, enrolment) => {
    expect(enrolCommandOf(enrolment)).toBeNull();
  });
});

describe('runnerTakesSubscription', () => {
  it.each([
    ['declares nothing', undefined, true],
    ['declares a subscription', ['subscription'] as const, true],
    ['declares both', ['api_key', 'subscription'] as const, true],
    ['declares an API key only', ['api_key'] as const, false],
  ])('judges a runner that %s', (_, accessSources, takes) => {
    const capabilities =
      accessSources === undefined
        ? { local: true, maxConcurrency: 1 }
        : { local: true, maxConcurrency: 1, accessSources };
    expect(runnerTakesSubscription(capabilities)).toBe(takes);
  });
});

describe('isRunnerScopeFixed (#797)', () => {
  it.each([
    ['a hosted runner', { hosted: true, isolation: 'container' } as const, true],
    ['a GitHub Actions identity', { hosted: false, isolation: 'actions-ephemeral' } as const, true],
    ['a machine runner', { hosted: false, isolation: 'user' } as const, false],
    ['a container runner on the owner’s host', { hosted: false, isolation: 'container' } as const, false],
  ])('judges %s', (_, runner, fixed) => {
    expect(isRunnerScopeFixed({ ...RUNNER, ...runner })).toBe(fixed);
  });
});

describe('runner guards', () => {
  it('accepts a runner as the Worker answers it', () => {
    expect(isRunnerDto(RUNNER)).toBe(true);
    expect(
      isRunnerDto({
        ...RUNNER,
        lastSeenAt: '2026-11-10T00:01:00.000Z',
        suspect: { at: '2026-11-10T00:01:00.000Z', reason: 'two-pollers' },
        revokedAt: '2026-11-10T00:02:00.000Z',
      }),
    ).toBe(true);
    expect(
      isRunnerDto({ ...RUNNER, pause: { reason: 'usage-limit', until: '2026-11-10T05:00:00.000Z' } }),
    ).toBe(true);
    for (const enroller of ['unrecorded', 'claimable', 'not-applicable']) {
      expect(isRunnerDto({ ...RUNNER, enroller })).toBe(true);
    }
  });

  it.each([
    ['no belowMinimum', { belowMinimum: undefined }],
    ['no enrolledByYou', { enrolledByYou: undefined }],
    ['a person in enrolledByYou', { enrolledByYou: 'user-1' }],
    ['no enrolledByName', { enrolledByName: undefined }],
    ['an empty enrolledByName', { enrolledByName: '' }],
    ['an unknown backend', { isolation: 'vm' }],
    ['a malformed id', { id: 'runner-1' }],
    ['an unknown suspect reason', { suspect: { at: '2026-11-10T00:00:00.000Z', reason: 'other' } }],
    ['a host without a hostname', { host: { os: 'darwin', arch: 'arm64' } }],
    ['no pause member', { pause: undefined }],
    ['an unknown pause reason', { pause: { reason: 'tired', until: '2026-11-10T05:00:00.000Z' } }],
    ['a pause without until', { pause: { reason: 'manual' } }],
    ['no enroller state', { enroller: undefined }],
    ['an unknown enroller state', { enroller: 'owner-1' }],
    ['no canWiden', { canWiden: undefined }],
    ['a non-boolean canWiden', { canWiden: 'yes' }],
    ['no unattributed count', { unattributedProjects: undefined }],
    ['a negative unattributed count', { unattributedProjects: -1 }],
    ['a fractional unattributed count', { unattributedProjects: 1.5 }],
  ])('refuses a runner with %s', (_, patch) => {
    expect(isRunnerDto({ ...RUNNER, ...patch })).toBe(false);
  });

  it('requires the release and the pending codes beside the list', () => {
    const release = { version: '0.2.0', minimumVersion: null };
    expect(isRunnerListDto({ runners: [RUNNER], pendingEnrolments: [], release })).toBe(true);
    expect(isRunnerListDto({ runners: [RUNNER], release })).toBe(false);
    expect(isRunnerListDto({ runners: [RUNNER], pendingEnrolments: [] })).toBe(false);
    expect(
      isRunnerListDto({
        runners: [RUNNER],
        pendingEnrolments: [],
        release: { version: 'not ok!', minimumVersion: null },
      }),
    ).toBe(false);
  });

  // #492: a pending code is named by its hash, never by the code.
  it('takes a list with or without pullProjects (#1552), never a negative or fractional count', () => {
    const list = {
      runners: [RUNNER],
      pendingEnrolments: [],
      release: { version: null, minimumVersion: null },
    };
    expect(isRunnerListDto({ ...list, pullProjects: 0 })).toBe(true);
    expect(isRunnerListDto({ ...list, pullProjects: 3 })).toBe(true);
    expect(isRunnerListDto({ ...list, pullProjects: -1 })).toBe(false);
    expect(isRunnerListDto({ ...list, pullProjects: 1.5 })).toBe(false);
  });

  it('takes a runner with or without lastCheck (#1552), and a check only in its exact shape', () => {
    const finishedAt = '2026-12-23T10:00:00.000Z';
    expect(isRunnerDto({ ...RUNNER, lastCheck: null })).toBe(true);
    expect(isRunnerDto({ ...RUNNER, lastCheck: { state: 'passed', reason: null, finishedAt } })).toBe(true);
    expect(
      isRunnerDto({ ...RUNNER, lastCheck: { state: 'failed', reason: 'credential-missing', finishedAt } }),
    ).toBe(true);
    // A newer API's reason reads as unknown later, it is not refused here.
    expect(isRunnerLastCheckDto({ state: 'failed', reason: 'some-new-code', finishedAt })).toBe(true);
    expect(isRunnerLastCheckDto({ state: 'failed', reason: null, finishedAt })).toBe(false);
    expect(isRunnerLastCheckDto({ state: 'passed', reason: 'timeout', finishedAt })).toBe(false);
    expect(isRunnerLastCheckDto({ state: 'queued', reason: null, finishedAt })).toBe(false);
    expect(isRunnerLastCheckDto({ state: 'failed', reason: '<b>', finishedAt })).toBe(false);
    expect(isRunnerDto({ ...RUNNER, lastCheck: { state: 'passed', reason: null } })).toBe(false);
  });

  describe('pending enrolments', () => {
    const PENDING = {
      id: 'a1'.repeat(32),
      name: 'Mac',
      projectScope: 'selected',
      allowedProjects: ['team-console'],
      createdAt: '2026-11-12T10:00:00.000Z',
      expiresAt: '2026-11-12T10:10:00.000Z',
    };

    it('narrows a pending code', () => {
      expect(isPendingEnrolmentDto(PENDING)).toBe(true);
      expect(
        isRunnerListDto({
          runners: [],
          pendingEnrolments: [PENDING],
          release: { version: null, minimumVersion: null },
        }),
      ).toBe(true);
    });

    it.each([
      ['an id that is not a SHA-256', { id: 'abc' }],
      ['an upper-case id', { id: 'A1'.repeat(32) }],
      ['a code in place of the id', { id: `tce_${'e'.repeat(43)}` }],
      ['no expiry', { expiresAt: 'soon' }],
      ['a project list that is not strings', { allowedProjects: [1] }],
      ['an unknown scope', { projectScope: 'everything' }],
      ['a list beside all (#775)', { projectScope: 'all' }],
    ])('refuses a pending code with %s', (_, patch) => {
      expect(isPendingEnrolmentDto({ ...PENDING, ...patch })).toBe(false);
    });

    it('takes a lowercase 64-hex id only', () => {
      expect(isEnrolmentId('0'.repeat(64))).toBe(true);
      expect(isEnrolmentId('0'.repeat(63))).toBe(false);
      expect(isEnrolmentId(42)).toBe(false);
    });
  });

  it('narrows an enrolment code answer', () => {
    const dto = {
      code: `tce_${'A'.repeat(43)}`,
      expiresAt: '2026-11-10T00:10:00.000Z',
      apiUrl: 'https://x.dev',
      audience: 'team-console:dev',
      name: 'Mac',
      projectScope: 'all',
      allowedProjects: [],
    };
    expect(isEnrolmentCodeDto(dto)).toBe(true);
    expect(isEnrolmentCodeDto({ ...dto, allowedProjects: ['x'] })).toBe(false);
    expect(isEnrolmentCodeDto({ ...dto, expiresAt: 'soon' })).toBe(false);
    expect(isEnrolmentCodeDto({ ...dto, code: 7 })).toBe(false);
  });
});

describe('runner policy guards', () => {
  it.each([
    { mode: 'any' },
    { mode: 'pinned', runner: RUNNER_ID },
    { mode: 'failover', preferred: RUNNER_ID, fallback: [OTHER_ID], offline_after_seconds: 300 },
  ])('accepts %j', (policy) => {
    expect(isRunnerPolicy(policy)).toBe(true);
    expect(isRunnerPolicyDto({ policy, effective: policy })).toBe(true);
    expect(isRunnerPolicyDto({ policy: null, effective: policy })).toBe(true);
  });

  it.each([
    ['a failover without its threshold', { mode: 'failover', preferred: RUNNER_ID, fallback: [OTHER_ID] }],
    [
      'a failover without fallbacks',
      { mode: 'failover', preferred: RUNNER_ID, fallback: [], offline_after_seconds: 300 },
    ],
    ['a pinned policy naming no runner', { mode: 'pinned' }],
    ['an unknown mode', { mode: 'round-robin' }],
    ['an extra member', { mode: 'any', runner: RUNNER_ID }],
  ])('refuses %s', (_, policy) => {
    expect(isRunnerPolicy(policy)).toBe(false);
  });

  it('refuses a DTO without an effective policy', () => {
    expect(isRunnerPolicyDto({ policy: null, effective: null })).toBe(false);
  });
});

// #571: the runner's pause body; the route answers every refusal 422 with the field.
describe('checkPauseRunnerInput', () => {
  const now = new Date('2026-11-13T12:00:00.000Z');

  it.each(['usage-limit', 'rate-limit', 'manual'])(
    'accepts %s with an until inside 24 hours, normalised',
    (reason) => {
      expect(checkPauseRunnerInput({ reason, until: '2026-11-13T13:00:00Z' }, now)).toEqual({
        ok: true,
        value: { reason, until: '2026-11-13T13:00:00.000Z' },
      });
    },
  );

  it('accepts until exactly 24 hours ahead', () => {
    const until = new Date(now.getTime() + RUNNER_PAUSE_MAX_SECONDS * 1000).toISOString();
    expect(checkPauseRunnerInput({ reason: 'usage-limit', until }, now).ok).toBe(true);
  });

  it.each([
    ['an unknown reason', { reason: 'tired', until: '2026-11-13T13:00:00.000Z' }, 'reason'],
    ['no reason', { until: '2026-11-13T13:00:00.000Z' }, 'reason'],
    ['until more than 24 hours ahead', { reason: 'usage-limit', until: '2026-11-14T12:00:00.001Z' }, 'until'],
    ['until now', { reason: 'usage-limit', until: '2026-11-13T12:00:00.000Z' }, 'until'],
    ['until in the past', { reason: 'rate-limit', until: '2026-11-13T11:00:00.000Z' }, 'until'],
    ['until with an offset', { reason: 'rate-limit', until: '2026-11-13T15:00:00+02:00' }, 'until'],
    ['until as a number', { reason: 'rate-limit', until: 1_763_038_800_000 }, 'until'],
    ['an impossible date', { reason: 'rate-limit', until: '2026-02-31T13:00:00.000Z' }, 'until'],
    ['an extra member', { reason: 'manual', until: '2026-11-13T13:00:00.000Z', runner: 'x' }, 'body'],
  ])('refuses %s', (_, body, field) => {
    const check = checkPauseRunnerInput(body, now);
    expect(check.ok).toBe(false);
    expect(check.ok ? null : check.field).toBe(field);
  });
});

describe('role keys (#1102)', () => {
  // RFC 8037 appendix A.2's public key; A.3 gives its RFC 7638 thumbprint.
  const KEY = { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' } as const;

  it('computes the RFC 7638 thumbprint of RFC 8037 A.3, labels ignored', async () => {
    expect(await ed25519JwkThumbprintOf(KEY)).toBe('kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k');
    const labelled = { ...KEY, alg: 'EdDSA', kid: 'k' } as unknown as typeof KEY;
    expect(await ed25519JwkThumbprintOf(labelled)).toBe('kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k');
  });

  it('takes a role and a public key, rotate defaulting to false, and keeps only the key members', () => {
    expect(checkRegisterRoleKeyInput({ role: 'qa', publicKeyJwk: { ...KEY, kid: 'k' } })).toEqual({
      ok: true,
      value: { role: 'qa', publicKeyJwk: KEY, rotate: false },
    });
    expect(checkRegisterRoleKeyInput({ role: 'security', publicKeyJwk: KEY, rotate: true }).ok).toBe(true);
  });

  it.each<[string, unknown, string]>([
    ['a role that does not review', { role: 'dev', publicKeyJwk: KEY }, 'role'],
    ['the orchestrator', { role: 'orchestrator', publicKeyJwk: KEY }, 'role'],
    ['a private key', { role: 'qa', publicKeyJwk: { ...KEY, d: KEY.x } }, 'publicKeyJwk'],
    ['another curve', { role: 'qa', publicKeyJwk: { ...KEY, crv: 'X25519' } }, 'publicKeyJwk'],
    ['an RSA key', { role: 'qa', publicKeyJwk: { kty: 'RSA', n: 'x', e: 'AQAB' } }, 'publicKeyJwk'],
    ['a rotate that is not a boolean', { role: 'qa', publicKeyJwk: KEY, rotate: 'yes' }, 'rotate'],
    ['another member', { role: 'qa', publicKeyJwk: KEY, runnerId: RUNNER_ID }, 'body'],
  ])('refuses %s', (_label, body, field) => {
    const result = checkRegisterRoleKeyInput(body);
    expect(result.ok ? null : result.field).toBe(field);
  });

  it('narrows a role key and the self answer that lists them', () => {
    const roleKey = { id: 1, role: 'reviewer', thumbprint: 'kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k' };
    expect(isRoleKeyDto(roleKey)).toBe(true);
    expect(isRoleKeyDto({ ...roleKey, role: 'pm' })).toBe(false);
    expect(isRoleKeyDto({ ...roleKey, id: 0 })).toBe(false);
    expect(isRoleKeyDto({ ...roleKey, thumbprint: 'short' })).toBe(false);
    const self = {
      runner: {
        id: RUNNER_ID,
        name: 'Mac',
        accountId: '01M6YSNJ00000000000000A001',
        isolation: 'user',
        version: '0.1.0',
        belowMinimum: false,
        pausedUntil: null,
        lastSeenAt: null,
        projectScope: 'all',
        allowedProjects: [],
      },
      projects: [],
    };
    // An API before #1102 sends no list: the runner reads it as unknown, never as an error.
    expect(isRunnerSelfDto(self)).toBe(true);
    expect(isRunnerSelfDto({ ...self, roleKeys: [roleKey] })).toBe(true);
    expect(isRunnerSelfDto({ ...self, roleKeys: [{ ...roleKey, id: -1 }] })).toBe(false);
  });
});
