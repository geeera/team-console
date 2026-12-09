import type {
  ResolvedTeamConfigDto,
  TeamEffort,
  TeamGraphDto,
  TeamGraphVerdict,
  TeamModel,
  TeamRole,
} from '@shared/contracts';
import { TEAM_GLYPH_FAMILY, type TeamFamily, type TeamGlyphName } from '@console/shared/ui';

/**
 * The team graph's view model (#781 S3, UX spec §2–§4): the fixed stages in flow order, what each one is doing now
 * and how it is set up, and the edges between them. Pure: copy is returned as keys and parameters, so the same
 * model serves both languages and the tests.
 */

/** Flow order = DOM order = arrow-key order. Named like the stage glyphs (`TeamGlyphName`). */
export const TEAM_GRAPH_NODES = [
  'you',
  'pm',
  'queue',
  'orchestrator',
  'developers',
  'qa',
  'review',
  'security',
  'merge',
] as const;
export type TeamGraphNodeId = (typeof TEAM_GRAPH_NODES)[number];

/** The six role hues (`--role-*`). */
export type TeamGraphFamily = TeamFamily;

export const DEVELOPER_TIERS: readonly TeamRole[] = ['dev', 'dev-light', 'dev-heavy'];
/** The quiet «Помогают» row under the flow. */
export const HELPER_ROLES = [
  'architect',
  'ux-designer',
  'ui-designer',
  'devops',
  'analyst',
  'scribe',
] as const satisfies readonly TeamRole[];
export type HelperRole = (typeof HELPER_ROLES)[number];
const isHelperRole = (role: TeamRole): role is HelperRole =>
  (HELPER_ROLES as readonly TeamRole[]).includes(role);

export const NODE_ROLES: Readonly<Record<TeamGraphNodeId, readonly TeamRole[]>> = {
  you: [],
  pm: ['pm'],
  queue: [],
  orchestrator: ['orchestrator'],
  developers: DEVELOPER_TIERS,
  qa: ['qa'],
  review: ['reviewer'],
  security: ['security'],
  merge: [],
};

/** The stage a role works at (#1183: its glyph and hue on the screens that name it); `null` for a helper. */
export function nodeOfRole(role: TeamRole): TeamGraphNodeId | null {
  return TEAM_GRAPH_NODES.find((node) => NODE_ROLES[node].includes(role)) ?? null;
}

/** Each stage role's node, as a record so a new role that is neither a stage's nor a helper fails to compile. */
const STAGE_OF_ROLE: Readonly<Record<Exclude<TeamRole, HelperRole>, TeamGraphNodeId>> = {
  pm: 'pm',
  orchestrator: 'orchestrator',
  dev: 'developers',
  'dev-light': 'developers',
  'dev-heavy': 'developers',
  qa: 'qa',
  reviewer: 'review',
  security: 'security',
};

/** The glyph that names a role on every screen (#1259): its stage's, or a helper's own. */
export function glyphOfRole(role: TeamRole): TeamGlyphName {
  return isHelperRole(role) ? role : STAGE_OF_ROLE[role];
}

export const NODE_NEXT: Readonly<Record<TeamGraphNodeId, readonly TeamGraphNodeId[]>> = {
  you: ['pm'],
  pm: ['queue'],
  queue: ['orchestrator'],
  orchestrator: ['developers'],
  developers: ['qa', 'review', 'security'],
  qa: ['merge'],
  review: ['merge'],
  security: ['merge'],
  merge: [],
};

export const NODE_FAMILY: Readonly<Record<TeamGraphNodeId, TeamGraphFamily>> = TEAM_GLYPH_FAMILY;

/**
 * Where the run stands, as the graph needs it. Only `running` and `waiting` move: a paused team or a stale read shows
 * its counts still, since nothing is «live» that cannot be seen moving (G5, G8).
 */
export type TeamGraphPhase = 'never' | 'ended' | 'running' | 'waiting' | 'paused' | 'stale';

export interface TeamGraphRunState {
  readonly phase: TeamGraphPhase;
  /** Steps the run has taken. */
  readonly step: number;
  readonly maxSteps: number;
  /** The run waits for the owner's answer (G3), not for a runner or a Continue. */
  readonly waitsForOwner: boolean;
}

export type TeamGraphTone = 'idle' | 'queued' | 'working' | 'waiting' | 'problem' | 'off';

/** A line of copy: a `teamGraph.*` key and its parameters. */
export interface TeamGraphText {
  readonly key: string;
  readonly params?: Readonly<Record<string, number>>;
}

/** One role's settings as a node shows them; «Разработчики» carries three. */
export interface TeamGraphTier {
  readonly role: TeamRole;
  readonly model: TeamModel;
  readonly effort: TeamEffort;
  readonly isOff: boolean;
  readonly running: number;
}

export interface TeamGraphItem {
  readonly n: number;
  readonly isRunning: boolean;
}

export interface TeamGraphLoad {
  readonly running: number;
  /** The sum of `max_parallel` over the node's enabled roles. */
  readonly capacity: number;
}

export interface TeamGraphNodeView {
  readonly id: TeamGraphNodeId;
  readonly family: TeamGraphFamily;
  readonly roles: readonly TeamRole[];
  readonly tone: TeamGraphTone;
  /** Working while the run moves: the node breathes and shows the live dot. */
  readonly isLive: boolean;
  readonly running: number;
  readonly queued: number;
  readonly failed: number;
  readonly lost: number;
  /** Up to three live items, running first (G13). */
  readonly items: readonly TeamGraphItem[];
  /** Live jobs beyond the item chips: «+N». */
  readonly more: number;
  /** Empty for the stages that are not roles, and until the team config is read. */
  readonly tiers: readonly TeamGraphTier[];
  readonly load: TeamGraphLoad | null;
  readonly state: TeamGraphText;
  readonly notes: readonly TeamGraphText[];
  readonly verdict: TeamGraphVerdict | null;
  readonly next: readonly TeamGraphNodeId[];
}

export type TeamGraphEdgeKind = 'flow' | 'back' | 'owner';
export type TeamGraphEdgeLook = 'idle' | 'active' | 'warning' | 'off';

export interface TeamGraphEdge {
  readonly from: TeamGraphNodeId;
  readonly to: TeamGraphNodeId;
  readonly kind: TeamGraphEdgeKind;
  readonly look: TeamGraphEdgeLook;
  /** «по необходимости»: security's edges. */
  readonly isDotted: boolean;
  readonly label: TeamGraphText | null;
}

export interface TeamGraphHelper {
  readonly role: TeamRole;
  readonly isOff: boolean;
  readonly running: number;
  readonly model: TeamModel | null;
}

export interface TeamGraphHero {
  readonly step: number;
  readonly maxSteps: number;
  /** 0–1. */
  readonly progress: number;
  readonly working: number;
  readonly queued: number;
  /** Open pull requests: what still waits for the merge. */
  readonly waiting: number;
  readonly merged: number;
}

export interface TeamGraphView {
  readonly nodes: readonly TeamGraphNodeView[];
  readonly edges: readonly TeamGraphEdge[];
  readonly helpers: readonly TeamGraphHelper[];
  readonly hero: TeamGraphHero;
  readonly isMoving: boolean;
}

export interface TeamGraphInput {
  readonly graph: TeamGraphDto;
  /** `null` until `GET …/team-config` answers: the graph then shows its counts without settings. */
  readonly config: ResolvedTeamConfigDto | null;
  readonly run: TeamGraphRunState;
}

/** The item chips a node shows; the rest is «+N» (UX spec G13). */
export const TEAM_GRAPH_CHIPS_MAX = 3;

const ZERO = { queued: 0, running: 0, failed: 0, lost: 0, items: [] as readonly number[] };

export function isMovingPhase(phase: TeamGraphPhase): boolean {
  return phase === 'running' || phase === 'waiting';
}

/** Live work anywhere, or a run on: the graph is read at the live cadence. */
export function isTeamGraphLive(graph: TeamGraphDto): boolean {
  return graph.window === 'run' || Object.values(graph.roles).some((role) => role.running + role.queued > 0);
}

/**
 * Merges the second read counts beyond the first, in the same window: the «Влито» stamp's trigger. A new window
 * (a run started or ended, midnight passed) restarts the count, so it is never read as a merge.
 */
export function mergedBetween(previous: TeamGraphDto | null, next: TeamGraphDto): number {
  if (previous === null || previous.window !== next.window || previous.windowStart !== next.windowStart) {
    return 0;
  }
  return Math.max(0, next.merge.merged - previous.merge.merged);
}

interface Tally {
  readonly queued: number;
  readonly running: number;
  readonly failed: number;
  readonly lost: number;
  readonly items: readonly TeamGraphItem[];
}

function tallyOf(graph: TeamGraphDto, roles: readonly TeamRole[]): Tally {
  const parts = roles.map((role) => graph.roles[role] ?? ZERO);
  const sum = (pick: (part: (typeof parts)[number]) => number): number =>
    parts.reduce((total, part) => total + pick(part), 0);
  // Each role lists its running items first: the first `running` of them run, the rest wait.
  const items = parts.flatMap((part) =>
    part.items.map((n, index) => ({ n, isRunning: index < part.running })),
  );
  return {
    queued: sum((part) => part.queued),
    running: sum((part) => part.running),
    failed: sum((part) => part.failed),
    lost: sum((part) => part.lost),
    items: [...items.filter((item) => item.isRunning), ...items.filter((item) => !item.isRunning)].slice(
      0,
      TEAM_GRAPH_CHIPS_MAX,
    ),
  };
}

function tiersOf(
  config: ResolvedTeamConfigDto | null,
  graph: TeamGraphDto,
  roles: readonly TeamRole[],
): TeamGraphTier[] {
  if (config === null) {
    return [];
  }
  return roles.map((role) => {
    const settings = config.roles[role];
    return {
      role,
      model: settings.model,
      effort: settings.effort,
      isOff: !settings.enabled,
      running: graph.roles[role]?.running ?? 0,
    };
  });
}

function countsText(tally: Tally, isPlural: boolean): TeamGraphText {
  if (tally.running > 0 && tally.queued > 0) {
    return { key: 'teamGraph.state.workingQueued', params: { running: tally.running, queued: tally.queued } };
  }
  if (tally.running > 0) {
    return { key: 'teamGraph.state.working', params: { n: tally.running } };
  }
  if (tally.queued > 0) {
    return { key: 'teamGraph.state.queued', params: { n: tally.queued } };
  }
  return { key: isPlural ? 'teamGraph.state.idlePlural' : 'teamGraph.state.idle' };
}

function roleToneOf(tally: Tally, isOff: boolean): TeamGraphTone {
  if (isOff) {
    return 'off';
  }
  if (tally.failed + tally.lost > 0) {
    return 'problem';
  }
  if (tally.running > 0) {
    return 'working';
  }
  return tally.queued > 0 ? 'queued' : 'idle';
}

function gateRuleOf(id: TeamGraphNodeId, config: ResolvedTeamConfigDto | null): TeamGraphText | null {
  if (id === 'security') {
    return { key: 'teamGraph.gate.whenNeeded' };
  }
  if (config === null || (id !== 'qa' && id !== 'review')) {
    return null;
  }
  const policy = id === 'qa' ? config.gates.qa : config.gates.reviewer;
  return { key: policy === 'code' ? 'teamGraph.gate.codeOnly' : 'teamGraph.gate.always' };
}

function nodeOf(id: TeamGraphNodeId, input: TeamGraphInput): TeamGraphNodeView {
  const { graph, config, run } = input;
  const roles = NODE_ROLES[id];
  const tally = tallyOf(graph, roles);
  const tiers = tiersOf(config, graph, roles);
  const isOff = tiers.length > 0 && tiers.every((tier) => tier.isOff);
  const isMoving = isMovingPhase(run.phase);
  let tone = roleToneOf(tally, isOff);
  let state = isOff ? { key: 'teamGraph.state.off' } : countsText(tally, id === 'developers');
  const notes: TeamGraphText[] = [];

  switch (id) {
    case 'you': {
      const questions = graph.owner.openQuestions ?? 0;
      const isWaiting = run.waitsForOwner || questions > 0;
      tone = isWaiting ? 'waiting' : 'idle';
      state = { key: isWaiting ? 'teamGraph.state.waitingYou' : 'teamGraph.you.idle' };
      if (questions > 0) {
        notes.push({ key: 'teamGraph.you.questions', params: { n: questions } });
      }
      break;
    }
    case 'queue':
      tone = 'idle';
      state =
        graph.queue.approved === null
          ? { key: 'teamGraph.queue.github' }
          : { key: 'teamGraph.queue.items', params: { n: graph.queue.approved } };
      if (config !== null) {
        const cap = config.caps.normal;
        notes.push({ key: 'teamGraph.queue.caps', params: { n: cap.dev_tasks, p: cap.parallel_devs } });
      }
      break;
    case 'orchestrator':
      if (run.phase === 'never' || run.phase === 'ended') {
        state = { key: 'teamGraph.orch.notStarted' };
      } else {
        state = { key: 'teamGraph.orch.step', params: { n: run.step, max: run.maxSteps } };
        if (run.phase === 'waiting') {
          tone = 'waiting';
        }
      }
      break;
    case 'qa':
    case 'review':
    case 'security': {
      const rule = gateRuleOf(id, config);
      if (rule !== null) {
        notes.push(rule);
      }
      break;
    }
    case 'merge': {
      const merge = graph.merge;
      tone = isMoving && merge.open > 0 ? 'queued' : 'idle';
      state =
        merge.open > 0
          ? { key: 'teamGraph.merge.open', params: { n: merge.open } }
          : { key: 'teamGraph.state.idle' };
      if (merge.passed > 0) {
        notes.push({ key: 'teamGraph.merge.passed', params: { n: merge.passed } });
      }
      if (merge.waitingVerdicts > 0) {
        notes.push({ key: 'teamGraph.merge.waitingVerdicts', params: { n: merge.waitingVerdicts } });
      }
      if (merge.blockedCi > 0) {
        notes.push({ key: 'teamGraph.merge.blockedCi', params: { n: merge.blockedCi } });
      }
      notes.push({
        key: graph.window === 'run' ? 'teamGraph.merge.mergedRun' : 'teamGraph.merge.mergedToday',
        params: { n: merge.merged },
      });
      break;
    }
    default:
      break;
  }

  const capacity =
    config === null
      ? 0
      : roles.reduce(
          (sum, role) => sum + (config.roles[role].enabled ? config.roles[role].max_parallel : 0),
          0,
        );
  // The PM answers one chat at a time: a ring there would only ever be empty or full.
  const hasLoad = capacity > 0 && id !== 'pm';
  const gate =
    id === 'qa'
      ? graph.gates.qa
      : id === 'review'
        ? graph.gates.reviewer
        : id === 'security'
          ? graph.gates.security
          : null;
  const live = tally.running + tally.queued;
  return {
    id,
    family: NODE_FAMILY[id],
    roles,
    tone,
    isLive: tone === 'working' && isMoving,
    running: tally.running,
    queued: tally.queued,
    failed: tally.failed,
    lost: tally.lost,
    items: tally.items,
    // «+N» follows three chips only: a step or a chat reply has no item number to chip, so it is never «+1».
    more: tally.items.length === TEAM_GRAPH_CHIPS_MAX ? Math.max(0, live - tally.items.length) : 0,
    tiers,
    load: hasLoad ? { running: tally.running, capacity } : null,
    state,
    notes,
    verdict: gate?.lastVerdict ?? null,
    next: NODE_NEXT[id],
  };
}

function edgesOf(
  nodes: ReadonlyMap<TeamGraphNodeId, TeamGraphNodeView>,
  input: TeamGraphInput,
): TeamGraphEdge[] {
  const { graph, config, run } = input;
  const isMoving = isMovingPhase(run.phase);
  const toneOf = (id: TeamGraphNodeId): TeamGraphTone => nodes.get(id)?.tone ?? 'idle';
  const isBusy = (id: TeamGraphNodeId): boolean => ['working', 'queued', 'problem'].includes(toneOf(id));
  const isOff = (id: TeamGraphNodeId): boolean => toneOf(id) === 'off';
  const flow = (
    from: TeamGraphNodeId,
    to: TeamGraphNodeId,
    isActive: boolean,
    isDotted = false,
  ): TeamGraphEdge => ({
    from,
    to,
    kind: 'flow',
    look: isOff(from) || isOff(to) ? 'off' : isMoving && isActive ? 'active' : 'idle',
    isDotted,
    label: null,
  });
  // A gate hands over to the merge while a verdict is fresh and its pull request still open.
  const handsOver = (role: 'qa' | 'reviewer' | 'security'): boolean =>
    graph.gates[role].lastVerdict !== null && graph.merge.open > 0;
  const edges: TeamGraphEdge[] = [
    {
      from: 'pm',
      to: 'you',
      kind: 'flow',
      look: (graph.owner.openQuestions ?? 0) > 0 ? 'warning' : 'idle',
      isDotted: false,
      label: null,
    },
    flow('pm', 'queue', isBusy('pm')),
    flow('queue', 'orchestrator', isBusy('orchestrator')),
    flow('orchestrator', 'developers', isBusy('developers')),
    flow('developers', 'qa', isBusy('qa')),
    flow('developers', 'review', isBusy('review')),
    flow('developers', 'security', isBusy('security'), true),
    flow('qa', 'merge', handsOver('qa')),
    flow('review', 'merge', handsOver('reviewer')),
    flow('security', 'merge', handsOver('security'), true),
    {
      from: 'security',
      to: 'developers',
      kind: 'back',
      look: 'idle',
      isDotted: false,
      label:
        config === null
          ? null
          : { key: 'teamGraph.edge.rework', params: { n: config.gates.max_rework_rounds } },
    },
  ];
  if (run.phase === 'waiting' && run.waitsForOwner) {
    edges.push({
      from: 'orchestrator',
      to: 'you',
      kind: 'owner',
      look: 'warning',
      isDotted: true,
      label: null,
    });
  }
  return edges;
}

export function teamGraphViewOf(input: TeamGraphInput): TeamGraphView {
  const { graph, config, run } = input;
  const nodes = TEAM_GRAPH_NODES.map((id) => nodeOf(id, input));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const developers = tallyOf(graph, DEVELOPER_TIERS);
  return {
    nodes,
    edges: edgesOf(byId, input),
    helpers: HELPER_ROLES.map((role) => ({
      role,
      isOff: config === null ? false : !config.roles[role].enabled,
      running: graph.roles[role]?.running ?? 0,
      model: config === null ? null : config.roles[role].model,
    })),
    hero: {
      step: run.step,
      maxSteps: run.maxSteps,
      progress: run.maxSteps > 0 ? Math.min(1, run.step / run.maxSteps) : 0,
      working: developers.running,
      queued: developers.queued,
      waiting: graph.merge.open,
      merged: graph.merge.merged,
    },
    isMoving: isMovingPhase(run.phase),
  };
}
