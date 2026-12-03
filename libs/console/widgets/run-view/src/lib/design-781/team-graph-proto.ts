import {
  afterEveryRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslocoService } from '@console/shared/i18n';
import {
  Banner,
  Button,
  Callout,
  Chip,
  Icon,
  IconButton,
  LiveDot,
  Segment,
  SegmentedRadio,
  Switch,
  type ChipTone,
  type IconName,
} from '@console/shared/ui';
import { COPY, EFFORT_NAMES, format, ROLE_NAMES, type CopyKey, type ProtoLang } from './team-graph.copy';
import {
  LOCKED_ROLES,
  MODEL_KEYS,
  MODEL_NAMES,
  type LiveJob,
  type ModelKey,
  type NodeId,
  type ProtoRole,
  type RoleConfig,
  type Scenario,
} from './team-graph.mock';

// Design prototype for #781 (UX spec on the issue). Not wired to any API and never exported from the lib: the
// stories under «Design/781» are its only consumer. Nodes are HTML buttons in flow order; the edges are one
// decorative SVG measured from the rendered nodes, so the same markup serves the Mac row and the phone column.

export type ProtoDevice = 'mac' | 'phone';
export type ProtoVariant = 'a' | 'b';
export type ProtoView = 'graph' | 'steps';
/** `v1` is the approved structure as first shown; the other three are the v2 visual directions (owner, 2026-12-03). */
export type ProtoLook = 'v1' | 'studio' | 'night' | 'paper';
type RoleFamily = 'intake' | 'plan' | 'build' | 'check' | 'guard' | 'ship';
type Selection = NodeId | `helper:${ProtoRole}`;
type NodeTone = 'idle' | 'queued' | 'working' | 'waiting' | 'problem' | 'off';
type EdgeLook = 'idle' | 'active' | 'warning' | 'off';

interface ConfigLine {
  readonly role: ProtoRole;
  readonly label: string;
  readonly model: string;
  readonly isOff: boolean;
  readonly live: number;
}

interface ChipView {
  readonly text: string;
  readonly tone: ChipTone;
  readonly icon: IconName | null;
}

interface NodeView {
  readonly id: NodeId;
  readonly name: string;
  readonly tone: NodeTone;
  readonly isLive: boolean;
  readonly stateText: string;
  readonly configLines: readonly ConfigLine[];
  readonly chips: readonly ChipView[];
  readonly extras: readonly string[];
  readonly a11y: string;
  readonly family: RoleFamily;
  readonly order: number;
  /** Running work against the node's capacity (`max_parallel`), 0–1; `null` where a ring would mean nothing. */
  readonly load: number | null;
  readonly loadText: string;
}

export interface GlyphShape {
  readonly kind: 'path' | 'circle';
  readonly d?: string;
  readonly cx?: number;
  readonly cy?: number;
  readonly r?: number;
}

interface EdgeSpec {
  readonly from: NodeId;
  readonly to: NodeId;
  readonly kind: 'flow' | 'back' | 'owner';
  readonly look: EdgeLook;
  readonly dotted: boolean;
  readonly label: string | null;
}

interface EdgePath {
  readonly key: string;
  readonly d: string;
  readonly look: EdgeLook;
  readonly dotted: boolean;
  readonly label: string | null;
  readonly labelX: number;
  readonly labelY: number;
}

const DEV_TIERS: readonly ProtoRole[] = ['dev', 'dev-light', 'dev-heavy'];
const HELPERS: readonly ProtoRole[] = [
  'architect',
  'ux-designer',
  'ui-designer',
  'devops',
  'analyst',
  'scribe',
];
const NODE_ROLES: Readonly<Record<NodeId, readonly ProtoRole[]>> = {
  you: [],
  pm: ['pm'],
  queue: [],
  orch: ['orchestrator'],
  devs: DEV_TIERS,
  qa: ['qa'],
  reviewer: ['reviewer'],
  security: ['security'],
  merge: [],
};
const FLOW: readonly NodeId[] = ['you', 'pm', 'queue', 'orch', 'devs', 'qa', 'reviewer', 'security', 'merge'];
const NEXT: Readonly<Record<NodeId, readonly NodeId[]>> = {
  you: ['pm'],
  pm: ['queue'],
  queue: ['orch'],
  orch: ['devs'],
  devs: ['qa', 'reviewer', 'security'],
  qa: ['merge'],
  reviewer: ['merge'],
  security: ['merge'],
  merge: [],
};
const JOB_ICONS: Readonly<Record<LiveJob['look'], IconName>> = {
  running: 'play',
  queued: 'clock',
  failed: 'x',
  lost: 'alert',
  silent: 'alert',
};
const TONE_ICONS: Readonly<Record<NodeTone, IconName | null>> = {
  idle: null,
  queued: 'clock',
  working: null,
  waiting: 'alert',
  problem: 'alert',
  off: 'minus',
};
const FAMILY: Readonly<Record<NodeId, RoleFamily>> = {
  you: 'intake',
  pm: 'intake',
  queue: 'plan',
  orch: 'plan',
  devs: 'build',
  qa: 'check',
  reviewer: 'check',
  security: 'guard',
  merge: 'ship',
};
const path = (d: string): GlyphShape => ({ kind: 'path', d });
const dot = (cx: number, cy: number, r: number): GlyphShape => ({ kind: 'circle', cx, cy, r });
/** 24-unit stroke glyphs, one per node; drawn inline so they take the role hue through `currentColor`. */
export const GLYPHS: Readonly<Record<NodeId, readonly GlyphShape[]>> = {
  you: [dot(12, 8, 4), path('M4 21c0-4.4 3.6-6.5 8-6.5s8 2.1 8 6.5')],
  pm: [path('M4 5.5h16v10.5H10l-6 4.5z'), path('M8.5 10h7M8.5 13h4.5')],
  queue: [path('M5 6.5h14M5 12h14M5 17.5h9'), dot(18.5, 17.5, 1.2)],
  orch: [dot(6, 12, 2.2), dot(18, 6, 2.2), dot(18, 18, 2.2), path('M8.1 11 15.9 7M8.1 13l7.8 4')],
  devs: [path('M9 7 4 12l5 5M15 7l5 5-5 5'), path('M13.2 5.5 10.8 18.5')],
  qa: [dot(12, 12, 8.5), path('M8.3 12.3l2.6 2.6 4.8-5.2')],
  reviewer: [path('M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z'), dot(12, 12, 3)],
  security: [path('M12 3 19 6v5.5c0 4.6-3 8-7 9.5-4-1.5-7-4.9-7-9.5V6z'), path('M9.2 12l2 2 3.6-3.8')],
  merge: [dot(6, 5, 2.2), dot(6, 19, 2.2), dot(18, 12, 2.2), path('M6 7.2v9.6M6 7.2c0 3.6 3.4 4.8 9.8 4.8')],
};
/** One full turn of the load ring, in the ring's own units (r = 21 in a 48-unit box). */
const RING_LENGTH = 2 * Math.PI * 21;
const MERGE_EVERY_MS = 7000;
const CELEBRATE_MS = 1800;

/** How far a rework curve swings outside the boxes it joins. */
const SWING = 28;

@Component({
  selector: 'tc-team-graph-proto',
  imports: [
    Banner,
    Button,
    Callout,
    Chip,
    FormsModule,
    Icon,
    IconButton,
    LiveDot,
    NgTemplateOutlet,
    Segment,
    SegmentedRadio,
    Switch,
  ],
  templateUrl: './team-graph-proto.html',
  styleUrls: ['./team-graph-proto.css', './team-graph-v2.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tg',
    '[attr.data-look]': 'look()',
    '[class.tg--v2]': 'look() !== "v1"',
    '[class.tg--celebrate]': 'celebrating()',
    '[attr.lang]': 'langKey()',
    '[class.tg--phone]': 'device() === "phone"',
    '[class.tg--mac]': 'device() === "mac"',
    '[class.tg--panel]': 'device() === "mac" && selection() !== null && view() === "graph"',
  },
})
export class TeamGraphProto {
  readonly scenario = input.required<Scenario>();
  readonly device = input<ProtoDevice>('mac');
  readonly variant = input<ProtoVariant>('a');
  readonly initialSelection = input<Selection | null>(null);
  readonly initialView = input<ProtoView>('graph');
  readonly look = input<ProtoLook>('v1');
  /** Story-only heartbeat: a merge lands every few seconds so the merge moment and the counters can be seen. */
  readonly live = input(false);

  protected readonly selection = linkedSignal<Selection | null>(() => this.initialSelection());
  protected readonly view = linkedSignal<ProtoView>(() => this.initialView());
  protected readonly overrides = signal<Readonly<Partial<Record<ProtoRole, Partial<RoleConfig>>>>>({});
  protected readonly savedRevision = signal<number | null>(null);
  protected readonly edges = signal<readonly EdgePath[]>([]);
  private readonly layoutTick = signal(0);
  protected readonly mergedExtra = signal(0);
  protected readonly celebrating = signal(false);
  protected readonly glyphs = GLYPHS;
  protected readonly ringLength = RING_LENGTH;

  private readonly graph = viewChild<ElementRef<HTMLElement>>('graph');
  private readonly transloco = inject(TranslocoService);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  protected readonly langKey = computed<ProtoLang>(() => (this.lang() === 'en' ? 'en' : 'ru'));

  protected readonly flow = FLOW;
  protected readonly models = MODEL_KEYS;
  protected readonly modelNames = MODEL_NAMES;
  protected readonly jobIcons = JOB_ICONS;
  protected readonly toneIcons = TONE_ICONS;

  protected readonly isOwner = computed(() => !this.scenario().isMember);
  protected readonly phase = computed(() => this.scenario().phase);
  /** Nothing is «live» while the team is paused or the data is stale: we cannot see it moving. */
  protected readonly isMoving = computed(() => ['running', 'waiting'].includes(this.phase()));

  protected readonly roles = computed<ReadonlyMap<ProtoRole, RoleConfig>>(() => {
    const overrides = this.overrides();
    return new Map(this.scenario().roles.map((role) => [role.role, { ...role, ...overrides[role.role] }]));
  });

  protected readonly nodes = computed<readonly NodeView[]>(() => FLOW.map((id) => this.nodeOf(id)));
  protected readonly nodeById = computed(() => new Map(this.nodes().map((node) => [node.id, node])));
  protected readonly visibleNodes = computed(() =>
    this.device() === 'phone' ? this.nodes().filter((node) => node.id !== 'you') : this.nodes(),
  );

  protected readonly helpers = computed(() =>
    HELPERS.map((role) => {
      const config = this.roleOf(role);
      const live = this.jobsOf([role]).filter((job) => job.look === 'running').length;
      return {
        role,
        name: this.roleName(role),
        isOff: !config.enabled,
        live,
        model: MODEL_NAMES[config.model],
      };
    }),
  );

  protected readonly runChip = computed(() => {
    const s = this.scenario();
    const values = { n: s.step, max: s.maxSteps };
    switch (s.phase) {
      case 'waiting':
        return { text: this.t('stateWaiting', values), tone: 'warning' as const };
      case 'paused':
        return { text: this.t('statePaused', values), tone: 'warning' as const };
      case 'idle':
        return { text: this.t('stateIdle'), tone: 'neutral' as const };
      case 'ended':
        return { text: this.t('stateEnded'), tone: 'neutral' as const };
      default:
        return { text: this.t('stateRunning', values), tone: 'accent' as const };
    }
  });

  protected readonly nowLine = computed(() => {
    const s = this.scenario();
    const devJobs = this.jobsOf(DEV_TIERS);
    switch (s.phase) {
      case 'waiting':
        return this.t('nowWaiting');
      case 'paused':
        return this.t('nowPaused');
      case 'idle':
        return this.t('nowIdle');
      case 'ended':
        return this.t('nowEnded', { n: s.lastRun?.steps ?? 0 });
      default:
        return this.t('nowRunning', {
          running: devJobs.filter((job) => job.look === 'running').length,
          queued: devJobs.filter((job) => job.look === 'queued').length,
        });
    }
  });

  protected readonly runnerText = computed(() => {
    const keys: Readonly<Record<Scenario['runner'], CopyKey>> = {
      ready: 'runnerReady',
      offline: 'runnerOffline',
      paused: 'runnerPaused',
      none: 'runnerNone',
    };
    return this.t(keys[this.scenario().runner]);
  });

  protected readonly selectedNode = computed(() => {
    const selected = this.selection();
    return selected === null || selected.startsWith('helper:')
      ? null
      : (this.nodeById().get(selected as NodeId) ?? null);
  });
  protected readonly selectedHelper = computed<ProtoRole | null>(() => {
    const selected = this.selection();
    return selected?.startsWith('helper:') ? (selected.slice('helper:'.length) as ProtoRole) : null;
  });
  protected readonly selectedRoles = computed<readonly ProtoRole[]>(() => {
    const helper = this.selectedHelper();
    if (helper !== null) {
      return [helper];
    }
    const node = this.selectedNode();
    return node === null ? [] : NODE_ROLES[node.id];
  });
  protected readonly selectedJobs = computed(() => this.jobsOf(this.selectedRoles()));
  protected readonly selectedTitle = computed(() => {
    const helper = this.selectedHelper();
    return helper === null ? (this.selectedNode()?.name ?? '') : this.roleName(helper);
  });

  private readonly edgeSpecs = computed<readonly EdgeSpec[]>(() => {
    const s = this.scenario();
    const moving = this.isMoving();
    const busy = (id: NodeId): boolean => {
      const node = this.nodeById().get(id);
      return (
        node !== undefined && (node.tone === 'working' || node.tone === 'queued' || node.tone === 'problem')
      );
    };
    const offOf = (id: NodeId): boolean => this.nodeById().get(id)?.tone === 'off';
    const flow = (from: NodeId, to: NodeId, isActive: boolean, dotted = false): EdgeSpec => ({
      from,
      to,
      kind: 'flow',
      look: offOf(to) || offOf(from) ? 'off' : moving && isActive ? 'active' : 'idle',
      dotted,
      label: null,
    });
    const specs: EdgeSpec[] = [
      flow('pm', 'queue', busy('pm')),
      flow('queue', 'orch', busy('orch')),
      flow('orch', 'devs', busy('devs')),
      flow('devs', 'qa', busy('qa')),
      flow('devs', 'reviewer', busy('reviewer')),
      flow('devs', 'security', busy('security'), true),
      flow('qa', 'merge', s.gateLive.qa.handedOver),
      flow('reviewer', 'merge', s.gateLive.reviewer.handedOver),
      flow('security', 'merge', s.gateLive.security.handedOver, true),
      {
        from: 'security',
        to: 'devs',
        kind: 'back',
        look: moving && s.reworkActive ? 'active' : 'idle',
        dotted: false,
        label: this.t('rework', { n: s.gates.reworkRounds }),
      },
    ];
    if (this.device() === 'mac') {
      specs.push({
        from: 'pm',
        to: 'you',
        kind: 'flow',
        look: s.questions > 0 ? 'warning' : 'idle',
        dotted: false,
        label: null,
      });
      if (s.phase === 'waiting') {
        specs.push({ from: 'orch', to: 'you', kind: 'owner', look: 'warning', dotted: true, label: null });
      }
    }
    return specs;
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const observer = new ResizeObserver(() => this.layoutTick.update((n) => n + 1));
    observer.observe(host);
    inject(DestroyRef).onDestroy(() => observer.disconnect());
    afterEveryRender({ read: () => this.measureEdges() });
    let celebrateTimer: ReturnType<typeof setTimeout> | null = null;
    const heartbeat = setInterval(() => {
      if (!this.live() || !this.isMoving()) {
        return;
      }
      this.mergedExtra.update((n) => n + 1);
      this.celebrating.set(true);
      celebrateTimer = setTimeout(() => this.celebrating.set(false), CELEBRATE_MS);
    }, MERGE_EVERY_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(heartbeat);
      if (celebrateTimer !== null) {
        clearTimeout(celebrateTimer);
      }
    });
  }

  protected readonly hero = computed(() => {
    const s = this.scenario();
    const minutes = s.elapsedMinutes ?? 72;
    const tasks = this.jobsOf(['dev', 'dev-light', 'dev-heavy']);
    return {
      step: this.t('heroStep', { n: s.step, max: s.maxSteps }),
      progress: s.maxSteps === 0 ? 0 : Math.min(1, s.step / s.maxSteps),
      elapsed: this.t('heroElapsed', { h: Math.floor(minutes / 60), m: minutes % 60 }),
      working: tasks.filter((job) => job.look === 'running').length,
      queued: tasks.filter((job) => job.look === 'queued').length,
      merged: s.merge.merged + this.mergedExtra(),
      waiting: s.merge.waiting,
    };
  });

  protected readonly particles = [0, 1, 2] as const;
  /** Roving tabindex (WAI-ARIA APG): the graph is one Tab stop; arrows move through the stages in flow order. */
  protected readonly focusedNode = signal<NodeId>('you');
  protected readonly rovingNode = computed<NodeId>(() => {
    const ids = this.visibleNodes().map((node) => node.id);
    return ids.includes(this.focusedNode()) ? this.focusedNode() : (ids[0] ?? 'pm');
  });

  protected onGraphKey(event: KeyboardEvent): void {
    const ids = this.visibleNodes().map((node) => node.id);
    const at = ids.indexOf(this.rovingNode());
    const target: Readonly<Record<string, number>> = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      Home: 0,
      End: ids.length - 1,
    };
    const next = target[event.key];
    if (next === undefined || ids.length === 0) {
      return;
    }
    event.preventDefault();
    const id = ids[Math.max(0, Math.min(ids.length - 1, next))];
    if (id !== undefined) {
      this.focusedNode.set(id);
      this.focusNode(id);
    }
  }

  protected readonly hasHero = computed(() =>
    ['running', 'waiting', 'paused', 'stale'].includes(this.phase()),
  );
  protected readonly activeEdges = computed(() => this.edges().filter((edge) => edge.look === 'active'));

  protected pathCss(d: string): string {
    return `path("${d}")`;
  }

  protected ringOffset(load: number): number {
    return RING_LENGTH * (1 - load);
  }

  protected t(key: CopyKey, values?: Readonly<Record<string, string | number>>): string {
    return format(COPY[this.langKey()][key], values);
  }

  protected roleName(role: ProtoRole): string {
    return ROLE_NAMES[this.langKey()][role];
  }

  protected effortName(role: RoleConfig): string {
    return EFFORT_NAMES[this.langKey()][role.effort];
  }

  protected roleOf(role: ProtoRole): RoleConfig {
    const config = this.roles().get(role);
    if (config === undefined) {
      throw new Error(`No mock config for role ${role}`);
    }
    return config;
  }

  protected isLocked(role: ProtoRole): boolean {
    return LOCKED_ROLES.includes(role);
  }

  protected jobLabel(job: LiveJob): string {
    switch (job.kind) {
      case 'review':
        return this.t('review', { n: job.item });
      case 'step':
        return this.t('stepJob', { n: job.item });
      case 'chat':
        return this.t('chatJob');
      case 'audit':
        return this.t('auditJob');
      default:
        return this.t('task', { n: job.item });
    }
  }

  protected jobMeta(job: LiveJob): string {
    const parts: string[] = [];
    if (job.look === 'queued') {
      parts.push(
        this.scenario().runner === 'ready' ? this.t('queued', { n: '' }).trim() : this.t('waitsRunner'),
      );
    } else if (job.look === 'silent') {
      parts.push(this.t('silent'));
    } else if (job.look === 'failed') {
      parts.push(this.t('failed', { n: '' }).trim());
    } else if (job.look === 'lost') {
      parts.push(this.t('lost'));
    } else {
      parts.push(this.t('minutes', { n: job.minutes }));
    }
    if (job.pr !== null && job.kind === 'task') {
      parts.push(this.t('pr', { n: job.pr }));
    }
    if (DEV_TIERS.includes(job.role) && this.selectedRoles().length > 1) {
      parts.unshift(this.tierName(job.role));
    }
    return parts.join(' · ');
  }

  protected tierName(role: ProtoRole): string {
    const keys: Partial<Record<ProtoRole, CopyKey>> = {
      dev: 'tierDev',
      'dev-light': 'tierLight',
      'dev-heavy': 'tierHeavy',
    };
    const key = keys[role];
    return key === undefined ? this.roleName(role) : this.t(key);
  }

  protected select(id: Selection): void {
    this.selection.set(this.selection() === id ? null : id);
    this.savedRevision.set(null);
  }

  protected closeDetails(): void {
    const closed = this.selection();
    this.selection.set(null);
    if (closed !== null) {
      queueMicrotask(() => this.focusNode(closed));
    }
  }

  protected setEnabled(role: ProtoRole, enabled: boolean): void {
    this.patch(role, { enabled });
  }

  protected setModel(role: ProtoRole, model: ModelKey): void {
    this.patch(role, { model });
  }

  protected undo(): void {
    this.overrides.set({});
    this.savedRevision.set(null);
  }

  private patch(role: ProtoRole, change: Partial<RoleConfig>): void {
    this.overrides.update((all) => ({ ...all, [role]: { ...all[role], ...change } }));
    this.savedRevision.set(13 + Object.keys(this.overrides()).length);
  }

  private focusNode(id: Selection): void {
    const graph = this.graph()?.nativeElement;
    graph?.querySelector<HTMLElement>(`[data-select="${id}"]`)?.focus();
  }

  private jobsOf(roles: readonly ProtoRole[]): readonly LiveJob[] {
    return this.scenario().jobs.filter((job) => roles.includes(job.role));
  }

  private nodeOf(id: NodeId): NodeView {
    const s = this.scenario();
    const roles = NODE_ROLES[id];
    const jobs = this.jobsOf(roles);
    const running = jobs.filter((job) => job.look === 'running').length;
    const queued = jobs.filter((job) => job.look === 'queued').length;
    const problems = jobs.filter(
      (job) => job.look === 'failed' || job.look === 'lost' || job.look === 'silent',
    );
    const configs = roles.map((role) => this.roleOf(role));
    const isOff = configs.length > 0 && configs.every((config) => !config.enabled);
    const chips: ChipView[] = [];
    const extras: string[] = [];

    let tone: NodeTone = isOff
      ? 'off'
      : problems.length > 0
        ? 'problem'
        : running > 0
          ? 'working'
          : queued > 0
            ? 'queued'
            : 'idle';
    let stateText = this.countsText(running, queued, isOff, id === 'devs');

    for (const job of jobs.filter((j) => j.kind === 'task').slice(0, 3)) {
      chips.push({
        text: `#${job.item}`,
        tone: job.look === 'running' ? 'accent' : job.look === 'queued' ? 'neutral' : 'danger',
        icon: job.look === 'queued' ? 'clock' : job.look === 'running' ? null : 'alert',
      });
    }
    const hidden = jobs.filter((j) => j.kind === 'task').length - 3;
    if (hidden > 0) {
      chips.push({ text: `+${hidden}`, tone: 'neutral', icon: null });
    }
    if (problems.length > 0) {
      chips.push({ text: this.t('failed', { n: problems.length }), tone: 'danger', icon: 'alert' });
    }

    switch (id) {
      case 'you':
        tone = s.questions > 0 || s.phase === 'waiting' ? 'waiting' : 'idle';
        stateText = tone === 'waiting' ? this.t('waitingYou') : this.t('youIdle');
        if (s.questions > 0) {
          extras.push(this.t('questionsN', { n: s.questions }));
        }
        break;
      case 'queue':
        tone = 'idle';
        stateText = this.t('items', { n: s.queue.approved });
        extras.push(this.t('inSprint', { n: s.queue.devTasks, p: s.queue.parallelDevs }));
        break;
      case 'orch':
        if (s.phase === 'idle' || s.phase === 'ended') {
          stateText = this.t('notStarted');
        } else {
          stateText = this.t('stepOf', { n: s.step, max: s.maxSteps });
          if (s.phase === 'waiting') {
            tone = 'waiting';
          }
        }
        break;
      case 'qa':
      case 'reviewer':
      case 'security': {
        const live = s.gateLive[id];
        const rule =
          id === 'security' ? this.t('whenNeeded') : this.t(s.gates[id] === 'code' ? 'codeOnly' : 'always');
        extras.push(rule);
        if (id === 'security' && live.neededFor > 0) {
          extras.push(this.t('neededFor', { n: live.neededFor }));
        }
        if (live.lastVerdict !== null) {
          chips.push({
            text: this.t(live.lastVerdict === 'approved' ? 'lastApproved' : 'lastChanges'),
            tone: live.lastVerdict === 'approved' ? 'success' : 'warning',
            icon: live.lastVerdict === 'approved' ? 'check' : 'pencil',
          });
        }
        for (const job of jobs.filter((j) => j.kind === 'review').slice(0, 2)) {
          chips.unshift({
            text: this.t('review', { n: job.item }),
            tone: job.look === 'running' ? 'accent' : job.look === 'queued' ? 'neutral' : 'danger',
            icon: job.look === 'queued' ? 'clock' : null,
          });
        }
        break;
      }
      case 'merge': {
        const m = s.merge;
        tone = m.waiting > 0 && this.isMoving() ? 'queued' : 'idle';
        stateText = m.waiting > 0 ? this.t('mergeWaiting', { n: m.waiting }) : this.t('idle');
        if (m.passed > 0) {
          extras.push(this.t('mergePassed', { n: m.passed }));
        }
        if (m.blockedCi > 0) {
          extras.push(this.t('mergeBlocked', { n: m.blockedCi }));
        }
        extras.push(
          this.t(m.window === 'run' ? 'mergedRun' : 'mergedToday', { n: m.merged + this.mergedExtra() }),
        );
        chips.push({
          text: this.t(s.gates.source === 'console' ? 'gateConsole' : 'gateGithub'),
          tone: 'neutral',
          icon: 'lock',
        });
        break;
      }
      default:
        break;
    }

    const configLines = configs.map((config) => ({
      role: config.role,
      label: id === 'devs' ? this.tierName(config.role) : '',
      model: MODEL_NAMES[config.model],
      isOff: !config.enabled,
      live: this.jobsOf([config.role]).filter((job) => job.look === 'running').length,
    }));
    const name = this.nodeName(id);
    const nextNames = NEXT[id].map((next) => this.nodeName(next)).join(', ');
    const capacity = configs
      .filter((config) => config.enabled)
      .reduce((sum, config) => sum + config.maxParallel, 0);
    const hasRing = capacity > 0 && id !== 'pm';
    return {
      id,
      name,
      tone,
      family: FAMILY[id],
      order: FLOW.indexOf(id),
      load: hasRing ? Math.min(1, running / capacity) : null,
      loadText: hasRing ? this.t('loadText', { n: running, cap: capacity }) : '',
      isLive: tone === 'working' && this.isMoving(),
      stateText,
      configLines,
      chips,
      extras,
      a11y: this.t('a11yNode', {
        name,
        state: stateText,
        config: this.configSpeech(
          configLines,
          hasRing ? this.t('loadText', { n: running, cap: capacity }) : '',
        ),
        next: nextNames === '' ? '—' : nextNames,
      }),
    };
  }

  /** What the node shows about its settings, spoken: «Opus 5.5» or «обычные Sonnet 5, сложные выключена». */
  private configSpeech(lines: readonly ConfigLine[], load: string): string {
    const config = lines
      .map((line) => `${line.label === '' ? '' : `${line.label} `}${line.isOff ? this.t('off') : line.model}`)
      .join(', ');
    return [config, load]
      .filter((part) => part !== '')
      .map((part) => `${part}. `)
      .join('');
  }

  private nodeName(id: NodeId): string {
    switch (id) {
      case 'you':
        return this.t('nodeYou');
      case 'queue':
        return this.t('nodeQueue');
      case 'devs':
        return this.t('nodeDevs');
      case 'merge':
        return this.t('nodeMerge');
      case 'orch':
        return this.roleName('orchestrator');
      default:
        return this.roleName(id);
    }
  }

  private countsText(running: number, queued: number, isOff: boolean, plural: boolean): string {
    if (isOff) {
      return this.t('off');
    }
    const parts: string[] = [];
    if (running > 0) {
      parts.push(this.t('working', { n: running }));
    }
    if (queued > 0) {
      parts.push(this.t('queued', { n: queued }));
    }
    return parts.length > 0 ? parts.join(' · ') : this.t(plural ? 'idlePlural' : 'idle');
  }

  /** Reads node boxes after each render; writes only when the geometry changed, so it settles in one extra pass. */
  private measureEdges(): void {
    this.layoutTick();
    const graph = this.graph()?.nativeElement;
    if (graph === undefined) {
      if (this.edges().length > 0) {
        this.edges.set([]);
      }
      return;
    }
    const origin = graph.getBoundingClientRect();
    const boxOf = (id: NodeId): DOMRect | null => {
      const element = graph.querySelector<HTMLElement>(`[data-node="${id}"]`);
      if (element === null) {
        return null;
      }
      const r = element.getBoundingClientRect();
      return new DOMRect(r.left - origin.left, r.top - origin.top, r.width, r.height);
    };
    const paths: EdgePath[] = [];
    for (const spec of this.edgeSpecs()) {
      const a = boxOf(spec.from);
      const b = boxOf(spec.to);
      if (a === null || b === null) {
        continue;
      }
      const path = this.pathOf(spec, a, b);
      paths.push({
        key: `${spec.from}-${spec.to}-${spec.kind}`,
        look: spec.look,
        dotted: spec.dotted,
        label: spec.label,
        ...path,
      });
    }
    const before = JSON.stringify(this.edges());
    if (before !== JSON.stringify(paths)) {
      this.edges.set(paths);
    }
  }

  private pathOf(spec: EdgeSpec, a: DOMRect, b: DOMRect): { d: string; labelX: number; labelY: number } {
    const r = (n: number): number => Math.round(n);
    if (spec.kind === 'owner') {
      // From the top of the orchestrator up and left into the side of «Вы».
      const x1 = a.left + a.width / 2;
      const y1 = a.top;
      const x2 = b.right;
      const y2 = b.top + b.height / 2;
      return {
        d: `M${r(x1)},${r(y1)} C${r(x1)},${r(y2)} ${r(x1)},${r(y2)} ${r(x2)},${r(y2)}`,
        labelX: 0,
        labelY: 0,
      };
    }
    if (spec.kind === 'back') {
      if (this.device() === 'phone') {
        // Out of the gate row on the left, up along the edge, back into the developers.
        const x1 = a.left;
        const y1 = a.top + a.height / 2;
        const x2 = b.left;
        const y2 = b.top + b.height / 2;
        const xs = Math.min(x1, x2) - SWING;
        return {
          d: `M${r(x1)},${r(y1)} C${r(xs)},${r(y1)} ${r(xs)},${r(y2)} ${r(x2)},${r(y2)}`,
          labelX: r(xs + SWING / 4),
          labelY: r((y1 + y2) / 2),
        };
      }
      // Under the gates and back into the developers' bottom edge.
      const x1 = a.left + a.width / 2;
      const y1 = a.bottom;
      const x2 = b.left + b.width / 2;
      const y2 = b.bottom;
      const ys = Math.max(y1, y2) + SWING;
      return {
        d: `M${r(x1)},${r(y1)} C${r(x1)},${r(ys)} ${r(x2)},${r(ys)} ${r(x2)},${r(y2)}`,
        labelX: r((x1 + x2) / 2),
        labelY: r(ys - SWING / 4),
      };
    }
    if (b.left >= a.right - 1) {
      const x1 = a.right;
      const y1 = a.top + a.height / 2;
      const x2 = b.left;
      const y2 = b.top + b.height / 2;
      const mid = (x1 + x2) / 2;
      return {
        d: `M${r(x1)},${r(y1)} C${r(mid)},${r(y1)} ${r(mid)},${r(y2)} ${r(x2)},${r(y2)}`,
        labelX: 0,
        labelY: 0,
      };
    }
    if (b.bottom <= a.top + 1) {
      const x1 = a.left + a.width / 2;
      const y1 = a.top;
      const x2 = b.left + b.width / 2;
      const y2 = b.bottom;
      const mid = (y1 + y2) / 2;
      return {
        d: `M${r(x1)},${r(y1)} C${r(x1)},${r(mid)} ${r(x2)},${r(mid)} ${r(x2)},${r(y2)}`,
        labelX: 0,
        labelY: 0,
      };
    }
    const x1 = a.left + a.width / 2;
    const y1 = a.bottom;
    const x2 = b.left + b.width / 2;
    const y2 = b.top;
    const mid = (y1 + y2) / 2;
    return {
      d: `M${r(x1)},${r(y1)} C${r(x1)},${r(mid)} ${r(x2)},${r(mid)} ${r(x2)},${r(y2)}`,
      labelX: 0,
      labelY: 0,
    };
  }
}
