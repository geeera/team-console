import { TEAM_ROLES, type TeamRole } from './team-config';
import { isTeamGraphDto, type TeamGraphDto, type TeamGraphRoleDto } from './team-graph';

const IDLE_ROLE: TeamGraphRoleDto = { queued: 0, running: 0, failed: 0, lost: 0, items: [] };
const IDLE_GATE = { queued: 0, running: 0, lastVerdict: null, lastAt: null };

function graph(overrides: Partial<TeamGraphDto> = {}): TeamGraphDto {
  return {
    generatedAt: '2026-12-03T10:00:00.000Z',
    window: 'today',
    windowStart: '2026-12-03T00:00:00.000Z',
    roles: Object.fromEntries(TEAM_ROLES.map((role) => [role, IDLE_ROLE])) as Record<
      TeamRole,
      TeamGraphRoleDto
    >,
    queue: { approved: 7 },
    gates: { qa: IDLE_GATE, reviewer: IDLE_GATE, security: IDLE_GATE },
    merge: { open: 3, passed: 1, waitingVerdicts: 1, blockedCi: 1, merged: 2 },
    owner: { openQuestions: 1 },
    runnerAvailability: 'ready',
    ...overrides,
  };
}

describe('isTeamGraphDto', () => {
  it('accepts a graph, and nulls for what a GitHub Issues project cannot count', () => {
    expect(isTeamGraphDto(graph())).toBe(true);
    expect(isTeamGraphDto(graph({ queue: { approved: null }, owner: { openQuestions: null } }))).toBe(true);
    expect(
      isTeamGraphDto(
        graph({
          window: 'run',
          gates: {
            qa: {
              queued: 1,
              running: 0,
              lastVerdict: 'CHANGES REQUESTED',
              lastAt: '2026-12-03T09:00:00.000Z',
            },
            reviewer: IDLE_GATE,
            security: IDLE_GATE,
          },
        }),
      ),
    ).toBe(true);
  });

  it('refuses a missing role or gate, a fourth item, a bad count or an unknown enum', () => {
    const { dev: _dev, ...withoutDev } = graph().roles;
    expect(isTeamGraphDto(graph({ roles: withoutDev as TeamGraphDto['roles'] }))).toBe(false);
    expect(isTeamGraphDto({ ...graph(), gates: { qa: IDLE_GATE, reviewer: IDLE_GATE } })).toBe(false);
    const busy = { ...graph().roles, dev: { ...IDLE_ROLE, running: 4, items: [1, 2, 3, 4] } };
    expect(isTeamGraphDto(graph({ roles: busy }))).toBe(false);
    const zeroItem = { ...graph().roles, dev: { ...IDLE_ROLE, items: [0] } };
    expect(isTeamGraphDto(graph({ roles: zeroItem }))).toBe(false);
    expect(isTeamGraphDto({ ...graph(), window: 'sprint' })).toBe(false);
    expect(isTeamGraphDto({ ...graph(), runnerAvailability: 'busy' })).toBe(false);
    expect(isTeamGraphDto({ ...graph(), merge: { ...graph().merge, open: -1 } })).toBe(false);
  });

  it('refuses a verdict text, a verdict without its instant, and merge parts above the open count', () => {
    const texted = {
      queued: 0,
      running: 0,
      lastVerdict: 'Looks good to me',
      lastAt: '2026-12-03T09:00:00.000Z',
    };
    expect(isTeamGraphDto({ ...graph(), gates: { ...graph().gates, qa: texted } })).toBe(false);
    const undated = { queued: 0, running: 0, lastVerdict: 'APPROVED', lastAt: null };
    expect(isTeamGraphDto({ ...graph(), gates: { ...graph().gates, qa: undated } })).toBe(false);
    expect(
      isTeamGraphDto(graph({ merge: { open: 1, passed: 1, waitingVerdicts: 1, blockedCi: 0, merged: 0 } })),
    ).toBe(false);
  });
});
