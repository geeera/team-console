import {
  TEAM_ROLES,
  type TeamGraphDto,
  type TeamGraphGateDto,
  type TeamGraphRoleDto,
  type TeamRole,
} from '@shared/contracts';

const IDLE_ROLE: TeamGraphRoleDto = { queued: 0, running: 0, failed: 0, lost: 0, items: [] };
const IDLE_GATE: TeamGraphGateDto = { queued: 0, running: 0, lastVerdict: null, lastAt: null };

export interface TeamGraphFixtureOverrides extends Partial<Omit<TeamGraphDto, 'roles' | 'gates'>> {
  readonly roles?: Partial<Record<TeamRole, Partial<TeamGraphRoleDto>>>;
  readonly gates?: Partial<Record<'qa' | 'reviewer' | 'security', Partial<TeamGraphGateDto>>>;
}

/** A graph for specs and stories: every role idle unless overridden; gate counts follow their role's, as S1 sends them. */
export function teamGraphFixture(overrides: TeamGraphFixtureOverrides = {}): TeamGraphDto {
  const { roles: roleOverrides = {}, gates: gateOverrides = {}, ...rest } = overrides;
  const roles = Object.fromEntries(
    TEAM_ROLES.map((role) => [role, { ...IDLE_ROLE, ...roleOverrides[role] }]),
  ) as Record<TeamRole, TeamGraphRoleDto>;
  const gateOf = (role: 'qa' | 'reviewer' | 'security'): TeamGraphGateDto => ({
    ...IDLE_GATE,
    queued: roles[role].queued,
    running: roles[role].running,
    ...gateOverrides[role],
  });
  return {
    generatedAt: '2026-12-03T10:00:00.000Z',
    window: 'today',
    windowStart: '2026-12-03T00:00:00.000Z',
    roles,
    queue: { approved: 0 },
    gates: { qa: gateOf('qa'), reviewer: gateOf('reviewer'), security: gateOf('security') },
    merge: { open: 0, passed: 0, waitingVerdicts: 0, blockedCi: 0, merged: 0 },
    owner: { openQuestions: 0 },
    runnerAvailability: 'ready',
    ...rest,
  };
}
