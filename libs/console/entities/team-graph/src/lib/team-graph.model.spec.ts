import { resolveTeamConfig, type ResolvedTeamConfigDto, type TeamConfig } from '@shared/contracts';
import { teamGraphFixture } from './team-graph.fixture';
import {
  isTeamGraphLive,
  mergedBetween,
  nodeOfRole,
  glyphOfRole,
  HELPER_ROLES,
  NODE_ROLES,
  TEAM_GRAPH_NODES,
  teamGraphViewOf,
  type TeamGraphInput,
  type TeamGraphNodeId,
  type TeamGraphRunState,
  type TeamGraphView,
} from './team-graph.model';

const RUNNING: TeamGraphRunState = { phase: 'running', step: 3, maxSteps: 20, waitsForOwner: false };
const NEVER: TeamGraphRunState = { phase: 'never', step: 0, maxSteps: 20, waitsForOwner: false };

function configOf(stored: Partial<TeamConfig> = {}): ResolvedTeamConfigDto {
  return resolveTeamConfig(
    { schema: 'team-config/v1', ...stored },
    { revision: 1, accessSource: 'subscription' },
  );
}

function viewOf(input: Partial<TeamGraphInput> = {}): TeamGraphView {
  return teamGraphViewOf({ graph: teamGraphFixture(), config: configOf(), run: RUNNING, ...input });
}

function node(view: TeamGraphView, id: TeamGraphNodeId) {
  const found = view.nodes.find((candidate) => candidate.id === id);
  if (found === undefined) {
    throw new Error(`no node ${id}`);
  }
  return found;
}

function edge(view: TeamGraphView, from: TeamGraphNodeId, to: TeamGraphNodeId) {
  return view.edges.find((candidate) => candidate.from === from && candidate.to === to);
}

describe('teamGraphViewOf', () => {
  it('lays the stages out in flow order, each with its family and the stages after it', () => {
    const view = viewOf();
    expect(view.nodes.map((n) => n.id)).toEqual(TEAM_GRAPH_NODES);
    expect(node(view, 'developers')).toMatchObject({ family: 'build', next: ['qa', 'review', 'security'] });
    expect(node(view, 'merge')).toMatchObject({ family: 'ship', next: [] });
    expect(view.helpers.map((helper) => helper.role)).toEqual([
      'architect',
      'ux-designer',
      'ui-designer',
      'devops',
      'analyst',
      'scribe',
    ]);
  });

  it('G1: idle, never ran — every stage free, the orchestrator not started, nothing moves', () => {
    const view = viewOf({ run: NEVER });
    expect(view.isMoving).toBe(false);
    expect(view.nodes.filter((n) => n.id !== 'queue').every((n) => n.tone === 'idle')).toBe(true);
    expect(node(view, 'orchestrator').state).toEqual({ key: 'teamGraph.orch.notStarted' });
    expect(node(view, 'developers').state).toEqual({ key: 'teamGraph.state.idlePlural' });
    expect(node(view, 'pm').state).toEqual({ key: 'teamGraph.state.idle' });
    expect(view.edges.some((e) => e.look === 'active')).toBe(false);
  });

  it('G2: running — counts, tiers, load against max_parallel, live nodes and active edges', () => {
    const graph = teamGraphFixture({
      window: 'run',
      roles: {
        orchestrator: { running: 1 },
        dev: { running: 2, queued: 1, items: [412, 418, 420] },
        'dev-light': { running: 0, queued: 0 },
        qa: { running: 1, items: [455] },
      },
    });
    const config = configOf({ roles: { dev: { max_parallel: 2 }, 'dev-light': { max_parallel: 1 } } });
    const view = viewOf({ graph, config });
    const developers = node(view, 'developers');
    expect(developers).toMatchObject({
      tone: 'working',
      isLive: true,
      running: 2,
      queued: 1,
      state: { key: 'teamGraph.state.workingQueued', params: { running: 2, queued: 1 } },
      items: [
        { n: 412, isRunning: true },
        { n: 418, isRunning: true },
        { n: 420, isRunning: false },
      ],
      more: 0,
    });
    expect(developers.tiers.map((tier) => tier.role)).toEqual(['dev', 'dev-light', 'dev-heavy']);
    expect(developers.load).toEqual({
      running: 2,
      capacity: 2 + 1 + (config.roles['dev-heavy'].enabled ? config.roles['dev-heavy'].max_parallel : 0),
    });
    expect(edge(view, 'orchestrator', 'developers')?.look).toBe('active');
    expect(edge(view, 'developers', 'qa')?.look).toBe('active');
    expect(edge(view, 'developers', 'review')?.look).toBe('idle');
    expect(edge(view, 'developers', 'security')?.isDotted).toBe(true);
    expect(view.hero).toMatchObject({ step: 3, maxSteps: 20, progress: 3 / 20, working: 2, queued: 1 });
  });

  it('G3: waiting for you — «Вы» and the orchestrator wait, and the run draws a dashed edge to the owner', () => {
    const view = viewOf({ run: { ...RUNNING, phase: 'waiting', waitsForOwner: true } });
    expect(node(view, 'you')).toMatchObject({
      tone: 'waiting',
      state: { key: 'teamGraph.state.waitingYou' },
    });
    expect(node(view, 'orchestrator').tone).toBe('waiting');
    expect(edge(view, 'orchestrator', 'you')).toMatchObject({
      kind: 'owner',
      look: 'warning',
      isDotted: true,
    });
  });

  it('G3: open questions make «Вы» wait and the PM edge to them a warning, even with no run', () => {
    const view = viewOf({ run: NEVER, graph: teamGraphFixture({ owner: { openQuestions: 2 } }) });
    expect(node(view, 'you')).toMatchObject({
      tone: 'waiting',
      notes: [{ key: 'teamGraph.you.questions', params: { n: 2 } }],
    });
    expect(edge(view, 'pm', 'you')?.look).toBe('warning');
    expect(edge(view, 'orchestrator', 'you')).toBeUndefined();
  });

  it('G4: a failed or lost job marks its stage as a problem, without stopping the run', () => {
    const graph = teamGraphFixture({ roles: { 'dev-light': { failed: 1 }, qa: { lost: 1 } } });
    const view = viewOf({ graph });
    expect(node(view, 'developers')).toMatchObject({ tone: 'problem', failed: 1, lost: 0 });
    expect(node(view, 'qa')).toMatchObject({ tone: 'problem', lost: 1 });
    expect(view.isMoving).toBe(true);
  });

  it('G5 and G8: a paused team or a stale read keeps its counts but nothing moves', () => {
    const graph = teamGraphFixture({ roles: { dev: { running: 1, items: [7] } } });
    for (const phase of ['paused', 'stale'] as const) {
      const view = viewOf({ graph, run: { ...RUNNING, phase } });
      expect(node(view, 'developers')).toMatchObject({ tone: 'working', isLive: false, running: 1 });
      expect(view.edges.some((e) => e.look === 'active')).toBe(false);
      expect(view.isMoving).toBe(false);
    }
  });

  it('G7: an ended run shows the window’s counts and an orchestrator that is not started', () => {
    const graph = teamGraphFixture({
      merge: { open: 0, passed: 0, waitingVerdicts: 0, blockedCi: 0, merged: 3 },
    });
    const view = viewOf({ graph, run: { ...NEVER, phase: 'ended' } });
    expect(node(view, 'orchestrator').state.key).toBe('teamGraph.orch.notStarted');
    expect(node(view, 'merge').notes).toContainEqual({
      key: 'teamGraph.merge.mergedToday',
      params: { n: 3 },
    });
    expect(view.hero.merged).toBe(3);
  });

  it('G11: a switched-off role is dashed, says so, and its edges never light up', () => {
    const config = configOf({ roles: { security: {}, 'dev-heavy': { enabled: false } } });
    const off = configOf({ roles: { 'ux-designer': { enabled: false } } });
    const view = viewOf({ config });
    const heavy = node(view, 'developers').tiers.find((tier) => tier.role === 'dev-heavy');
    expect(heavy?.isOff).toBe(true);
    expect(node(view, 'developers').tone).not.toBe('off');
    expect(viewOf({ config: off }).helpers.find((h) => h.role === 'ux-designer')?.isOff).toBe(true);
    const allOff = configOf({
      roles: { dev: { enabled: false }, 'dev-light': { enabled: false }, 'dev-heavy': { enabled: false } },
    });
    const graph = teamGraphFixture({ roles: { orchestrator: { running: 1 } } });
    const offView = viewOf({ config: allOff, graph });
    expect(node(offView, 'developers')).toMatchObject({ tone: 'off', state: { key: 'teamGraph.state.off' } });
    expect(edge(offView, 'orchestrator', 'developers')?.look).toBe('off');
  });

  it('G12: a gate that checks code only says so; security joins when needed', () => {
    const view = viewOf({ config: configOf({ gates: { qa: 'code', reviewer: 'always' } }) });
    expect(node(view, 'qa').notes).toEqual([{ key: 'teamGraph.gate.codeOnly' }]);
    expect(node(view, 'review').notes).toEqual([{ key: 'teamGraph.gate.always' }]);
    expect(node(view, 'security').notes).toEqual([{ key: 'teamGraph.gate.whenNeeded' }]);
  });

  it('G13: three item chips at most, the rest as «+N»', () => {
    const graph = teamGraphFixture({
      roles: {
        dev: { running: 3, queued: 2, items: [1, 2, 3] },
        'dev-heavy': { running: 1, items: [9] },
      },
    });
    const developers = node(viewOf({ graph }), 'developers');
    expect(developers.items.map((item) => item.n)).toEqual([1, 2, 3]);
    expect(developers.more).toBe(6 - 3);
    const orchestrator = viewOf({ graph: teamGraphFixture({ roles: { orchestrator: { running: 1 } } }) });
    expect(node(orchestrator, 'orchestrator')).toMatchObject({ items: [], more: 0 });
  });

  it('reads the gates’ last verdicts and the merge parts', () => {
    const graph = teamGraphFixture({
      window: 'run',
      gates: { reviewer: { lastVerdict: 'CHANGES REQUESTED', lastAt: '2026-12-03T09:00:00.000Z' } },
      merge: { open: 4, passed: 1, waitingVerdicts: 2, blockedCi: 1, merged: 5 },
    });
    const view = viewOf({ graph });
    expect(node(view, 'review').verdict).toBe('CHANGES REQUESTED');
    expect(node(view, 'qa').verdict).toBeNull();
    expect(node(view, 'merge')).toMatchObject({
      tone: 'queued',
      state: { key: 'teamGraph.merge.open', params: { n: 4 } },
      notes: [
        { key: 'teamGraph.merge.passed', params: { n: 1 } },
        { key: 'teamGraph.merge.waitingVerdicts', params: { n: 2 } },
        { key: 'teamGraph.merge.blockedCi', params: { n: 1 } },
        { key: 'teamGraph.merge.mergedRun', params: { n: 5 } },
      ],
    });
    expect(edge(view, 'review', 'merge')?.look).toBe('active');
    expect(edge(view, 'qa', 'merge')?.look).toBe('idle');
  });

  it('shows the queue on the console tracker, and says it lives in GitHub Issues otherwise', () => {
    expect(node(viewOf({ graph: teamGraphFixture({ queue: { approved: 7 } }) }), 'queue')).toMatchObject({
      state: { key: 'teamGraph.queue.items', params: { n: 7 } },
      notes: [{ key: 'teamGraph.queue.caps', params: expect.any(Object) }],
    });
    expect(node(viewOf({ graph: teamGraphFixture({ queue: { approved: null } }) }), 'queue').state).toEqual({
      key: 'teamGraph.queue.github',
    });
  });

  it('without the team config, shows counts with no settings, ring or rework label', () => {
    const view = viewOf({ config: null });
    expect(node(view, 'developers')).toMatchObject({ tiers: [], load: null });
    expect(edge(view, 'security', 'developers')?.label).toBeNull();
    expect(view.helpers.every((helper) => helper.model === null && !helper.isOff)).toBe(true);
  });

  it('never draws a load ring on the PM', () => {
    expect(node(viewOf(), 'pm').load).toBeNull();
    expect(node(viewOf(), 'orchestrator').load).not.toBeNull();
  });
});

describe('mergedBetween', () => {
  const at = (merged: number, windowStart = '2026-12-03T00:00:00.000Z') =>
    teamGraphFixture({
      windowStart,
      merge: { open: 0, passed: 0, waitingVerdicts: 0, blockedCi: 0, merged },
    });

  it('counts merges seen between two reads of the same window', () => {
    expect(mergedBetween(at(2), at(3))).toBe(1);
    expect(mergedBetween(at(3), at(3))).toBe(0);
  });

  it('never stamps the first read, a new window, or a count that went down', () => {
    expect(mergedBetween(null, at(3))).toBe(0);
    expect(mergedBetween(at(2), at(5, '2026-12-04T00:00:00.000Z'))).toBe(0);
    expect(mergedBetween(at(4), at(1))).toBe(0);
  });
});

describe('isTeamGraphLive', () => {
  it('is live while a run is on or any job is live', () => {
    expect(isTeamGraphLive(teamGraphFixture())).toBe(false);
    expect(isTeamGraphLive(teamGraphFixture({ window: 'run' }))).toBe(true);
    expect(isTeamGraphLive(teamGraphFixture({ roles: { pm: { queued: 1 } } }))).toBe(true);
  });
});

describe('glyphOfRole', () => {
  it('names a stage role by its stage and a helper by its own glyph (#1259)', () => {
    expect(glyphOfRole('dev-heavy')).toBe('developers');
    expect(glyphOfRole('reviewer')).toBe('review');
    expect(glyphOfRole('architect')).toBe('architect');
    expect(glyphOfRole('ui-designer')).toBe('ui-designer');
  });

  it('agrees with the graph: a stage role gets the node that lists it', () => {
    for (const node of TEAM_GRAPH_NODES) {
      for (const role of NODE_ROLES[node]) {
        expect(glyphOfRole(role)).toBe(node);
      }
    }
    for (const role of HELPER_ROLES) {
      expect(nodeOfRole(role)).toBeNull();
    }
  });
});

describe('nodeOfRole', () => {
  it('finds the stage each team role works at', () => {
    expect(nodeOfRole('pm')).toBe('pm');
    expect(nodeOfRole('dev-heavy')).toBe('developers');
    expect(nodeOfRole('reviewer')).toBe('review');
    expect(nodeOfRole('security')).toBe('security');
  });

  it('has no stage for a helper role', () => {
    expect(nodeOfRole('architect')).toBeNull();
    expect(nodeOfRole('scribe')).toBeNull();
  });
});
