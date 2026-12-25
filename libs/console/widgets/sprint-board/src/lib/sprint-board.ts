import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  ErrorHandler,
  inject,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
  TemplateRef,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ItemsApi, TrackerFailureBlock, type FailedWrite, type TrackerRead } from '@console/entities/item';
import { JOBS_TILE_ICONS, JobsStore } from '@console/entities/job';
import {
  NeedsYouCounts,
  PermissionSettingsLink,
  ProjectSetupLink,
  spaceUrlOf,
} from '@console/entities/project';
import { d3RunnerOf, projectAccountRoleOf, projectPauseOf, RunnersStore } from '@console/entities/runner';
import {
  ciSummaryOf,
  daysUntilDemo,
  demoDayOf,
  NO_STATUS,
  pullsByUrgency,
  SprintApi,
  SPRINT_CI_ICONS,
  SprintBoard as SprintBoardModel,
  SprintItemList,
  SprintRunList,
  SPRINT_TIERS,
  SprintTierIcon,
  STATUS_ORDER,
  statusColumnsOf,
  TEAM_RUN_ICONS,
  trackerSprintPartOf,
  UnexpectedSprintResponse,
} from '@console/entities/sprint';
import { CostBreakdown, CostLoader } from '@console/features/cost-breakdown';
import type { ItemMove } from '@console/features/move-item';
import { RequestChange } from '@console/features/request-change';
import { SprintControls } from '@console/features/sprint-controls';
import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import {
  localDayOf,
  localNumberOf,
  LocalNumberPipe,
  localTimeOf,
  pluralKeyOf,
  TranslocoPipe,
  TranslocoPluralPipe,
  TranslocoService,
} from '@console/shared/i18n';
import { PersistedStateStore } from '@console/shared/persisted-state';
import {
  ActionBar,
  ActionBarItem,
  Button,
  focusAfterRender,
  injectRetryFocus,
  isTabletSignal,
  Icon,
  Lane,
  markArrival,
  type Arrival,
  Lanes,
  Stat,
  Stats,
  StatTone,
  StateBlock,
  TabPanel,
  Tabs,
  Toaster,
} from '@console/shared/ui';
import {
  currentSprintOf,
  PERMISSION_NOT_ACCEPTED_PROBLEM,
  permissionSettingsUrlOf,
  type ItemDto,
  type ItemSummaryDto,
  type TrackerSprintDto,
} from '@shared/contracts';
import { BoardJobs, type JobsPauseLine } from './board-jobs';
import { BoardRunLog } from './board-run-log';
import { BoardMoveButton } from './board-move-button';
import { DemoLeaf } from './demo-leaf';
import {
  arrivalsLast,
  BoardMoves,
  elementRefOf,
  itemsAfterMove,
  moveButtonOf,
  movesSection,
  placedInLane,
} from './board-moves';

/** Without a usable `Retry-After` on a 429 (missing, invalid or 0), the board waits this long before it asks again. */
export const DEFAULT_RETRY_SECONDS = 60;
/** Bounds on the automatic retry: never a tight loop, never past `setTimeout`'s range or an hour. */
export const MIN_RETRY_SECONDS = 5;
export const MAX_RETRY_SECONDS = 3600;

/** Rows a list shows before «Show N more» (#275 §3). */
export const BOARD_LIST_LIMIT = 5;

/** The board's sections on a narrow screen; also the `?tab=` values (`tasks` is the default and needs none). */
export const BOARD_TABS = ['tasks', 'pr', 'runs'] as const;
export type BoardTab = (typeof BOARD_TABS)[number];

export function isBoardTab(value: unknown): value is BoardTab {
  return typeof value === 'string' && (BOARD_TABS as readonly string[]).includes(value);
}

/** The lane a narrow screen opens on: the blockers when there are any, else the work in progress (#275 §3). */
export const PREFERRED_LANES: readonly string[] = ['blocked', 'in-progress'];

/**
 * How the status tiles sit (#275, #294), by the board's own width (the Commands pane beside it takes room too):
 * `auto` on a narrow screen (2×2, one column at large text), else as many as keep «1 PR не прошёл» whole —
 * five in a row, four in a row (open items under Done), or 2×2.
 */
export type TileLayout = 'auto' | 'five' | 'four' | 'two';

/** Narrowest board for five tiles in a row, and for four: every tile keeps about 180 px. */
export const FIVE_TILES_MIN_WIDTH = 932;
export const FOUR_TILES_MIN_WIDTH = 744;

export function tileLayoutOf(boardWidth: number | null, isCompact: boolean): TileLayout {
  if (isCompact) {
    return 'auto';
  }
  if (boardWidth === null || boardWidth >= FIVE_TILES_MIN_WIDTH) {
    return 'five';
  }
  return boardWidth >= FOUR_TILES_MIN_WIDTH ? 'four' : 'two';
}

const TILE_COLUMNS: Readonly<Record<TileLayout, number | null>> = { auto: null, five: 5, four: 4, two: 2 };

/** The wait before the automatic retry, from the 429's `Retry-After` seconds. */
export function retryDelaySeconds(retryAfter: number | null): number {
  if (retryAfter === null || !Number.isFinite(retryAfter) || retryAfter <= 0) {
    return DEFAULT_RETRY_SECONDS;
  }
  return Math.min(MAX_RETRY_SECONDS, Math.max(MIN_RETRY_SECONDS, retryAfter));
}

/** The first `limit` items (a list's window: #275's five, a folder lane's 30 more per press, #557). */
export function visibleItemsOf<T>(items: readonly T[], limit = BOARD_LIST_LIMIT): readonly T[] {
  return items.length > limit ? items.slice(0, limit) : items;
}

/** How many rows lie past the window; 0 means the list needs no «Show more». */
export function hiddenCountOf(items: readonly unknown[], limit = BOARD_LIST_LIMIT): number {
  return Math.max(0, items.length - limit);
}

const KNOWN_STATUSES: ReadonlySet<string> = new Set([...STATUS_ORDER, NO_STATUS]);

/** A lane's heading; an unknown `status:*` label is shown as written in the repository (plain text, like a title). */
export function laneNameOf(status: string, translate: (key: string) => string): string {
  return KNOWN_STATUSES.has(status) ? translate(`board.status.${status}`) : status;
}

export type BoardFailure =
  'rate-limited' | 'not-installed' | 'permission-not-accepted' | 'offline' | 'unavailable';

const BOARD_FAILURES: HttpFailureTable<BoardFailure> = {
  sessionExpired: 'unavailable',
  offline: 'offline',
  bySlug: {
    'github-rate-limit': 'rate-limited',
    [PERMISSION_NOT_ACCEPTED_PROBLEM]: 'permission-not-accepted',
    'github-app-not-installed': 'not-installed',
  },
  byStatus: { 429: 'rate-limited' },
  otherwise: 'unavailable',
};

type TrackerReadFailure = Extract<TrackerRead<never>, { ok: false }>['reason'];

/** A tracker read of the board (#556) that did not answer; the board shows it as its own failure states. */
class TrackerBoardReadError extends Error {
  constructor(readonly reason: TrackerReadFailure) {
    super(`tracker board read failed: ${reason}`);
    this.name = 'TrackerBoardReadError';
  }
}

function trackerValueOf<T>(read: TrackerRead<T>): T {
  if (!read.ok) {
    throw new TrackerBoardReadError(read.reason);
  }
  return read.value;
}

/** The current sprint as the tracker read it (#556), kept so a move can redraw it without a reload (#558). */
interface TrackerSprintRead {
  readonly sprint: TrackerSprintDto | null;
  readonly items: readonly ItemSummaryDto[];
}

interface BoardLoadFailure {
  readonly failure: BoardFailure;
  /** When the automatic retry fires; `null` when none is scheduled (then only Retry is offered). */
  readonly retryAt: number | null;
  /** `permission-not-accepted` (#792): the installation's settings page, when the Worker named one on github.com. */
  readonly settingsUrl: string | null;
}

type BoardState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly board: SprintBoardModel }
  | ({ readonly kind: 'failed' } & BoardLoadFailure);

/** The project the board reads; the slug picks the read model, the name is for copy only. */
export interface SprintBoardProject {
  readonly slug: string;
  readonly name: string;
  /**
   * On the console tracker (#464): the "Run log" tile and the runs section read the project's jobs (`jobs`,
   * `job_events`) with Run now, instead of the GitHub run log.
   */
  readonly isOnConsoleTracker?: boolean;
  /** The project's own account (#870, `ProjectDto.accountId`), so the caller's role is read there. */
  readonly accountId?: string;
}

let nextBoardId = 0;

/** What the page's backlog template is told (#1423 O6): `true` when it sits in the tasks column under the strip. */
export interface BoardBacklogContext {
  readonly $implicit: boolean;
}

/** The list a tile jumps to. */
type TileTarget = 'pulls' | 'runs' | 'questions';

/**
 * A project's current sprint, read-only (#18), laid out so the key status is on the first screen (#275): the sprint
 * title and demo date, then status tiles (done, CI, runs, «waiting for you» — the last three jump to their list), then
 * the issues by lane, the open pull requests (#131) and the team's last runs (#132). Below the tablet breakpoint the
 * three lists are tabs; above it they are two columns (laid out by the board's container width). Every list shows
 * `BOARD_LIST_LIMIT` rows, then «Show N more». Everything comes from one `GET /api/v1/projects/:slug/sprint`, plus
 * the «waiting for you» count the shell already polls; nothing here writes.
 */
@Component({
  selector: 'tc-sprint-board',
  imports: [
    ActionBar,
    ActionBarItem,
    BoardJobs,
    BoardRunLog,
    BoardMoveButton,
    Button,
    CostBreakdown,
    DemoLeaf,
    Icon,
    Lane,
    Lanes,
    LocalNumberPipe,
    NgTemplateOutlet,
    PermissionSettingsLink,
    ProjectSetupLink,
    SprintItemList,
    SprintRunList,
    SprintTierIcon,
    Stat,
    Stats,
    StateBlock,
    TabPanel,
    Tabs,
    TrackerFailureBlock,
    TranslocoPipe,
    TranslocoPluralPipe,
  ],
  templateUrl: './sprint-board.html',
  styleUrl: './sprint-board.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-sprint-board' },
  providers: [CostLoader, JobsStore],
})
export class SprintBoard {
  private readonly api = inject(SprintApi);
  private readonly items = inject(ItemsApi);
  private readonly transloco = inject(TranslocoService);
  private readonly errors = inject(ErrorHandler);
  private readonly sprintControls = inject(SprintControls);
  private readonly requestChange = inject(RequestChange);
  private readonly toaster = inject(Toaster);
  private readonly router = inject(Router);
  private readonly needsYou = inject(NeedsYouCounts);
  private readonly persisted = inject(PersistedStateStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly jobs = inject(JobsStore);
  private readonly runners = inject(RunnersStore);
  private readonly injector = inject(Injector);

  readonly project = input.required<SprintBoardProject>();
  /** The `?tab=` of a deep link; anything but a `BoardTab` is ignored. */
  readonly initialTab = input<string | null>(null);
  /**
   * Move demo and Ask the PM by the sprint title. Off while the Commands pane beside the board shows the same two
   * (#766: no duplicated buttons on one screen).
   */
  readonly sprintActions = input(true);
  /** #1145: the page's plan action (Create sprint) — in the sprint's own action row, or under the no-sprint state. */
  readonly planAction = input<TemplateRef<unknown> | null>(null);
  /**
   * #1423 O6: the page's backlog (the #557 folders). Under the whole board as before, but when the sprint came back
   * empty, or there is none, it rises into the tasks column right under the strip on a wide board; the phone keeps it
   * under the tabs. It is placed once the board has loaded, so the folders read their list once.
   */
  readonly backlog = input<TemplateRef<BoardBacklogContext> | null>(null);

  protected readonly titleId = `tc-sprint-board-title-${nextBoardId++}`;
  protected readonly state = signal<BoardState>({ kind: 'loading' });
  protected readonly tiers = SPRINT_TIERS;
  protected readonly preferredLanes = PREFERRED_LANES;
  protected readonly limit = BOARD_LIST_LIMIT;
  /** The lane shown on a narrow screen; kept here so a refresh (Retry, the 429 retry) keeps the owner's lane. */
  protected readonly selectedLane = signal<string | null>(null);
  protected readonly tab = signal<BoardTab>('tasks');
  /** Lists opened past their first rows («lane:<status>», «pulls»), and «done» once its folded lane is shown. */
  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  /** The Move demo dialog is open or its answer is on its way: a second press waits. */
  protected readonly isMovingDemo = signal(false);
  /** The Ask the PM picker or form is open: a second press waits. */
  protected readonly isAsking = signal(false);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  /** Below the tablet breakpoint the board is the iPhone layout: four tiles, the lists as tabs (#275 §3). */
  protected readonly compact = isTabletSignal();
  /** The board's own width; `null` until measured (and where `ResizeObserver` is missing). */
  private readonly width = signal<number | null>(null);
  protected readonly tileLayout = computed(() => tileLayoutOf(this.width(), this.compact()));
  protected readonly tileColumns = computed(() => TILE_COLUMNS[this.tileLayout()]);
  private readonly tabs = viewChild(Tabs);
  private readonly boardJobs = viewChild(BoardJobs);
  private readonly boardTitle = viewChild<ElementRef<HTMLElement>>('boardTitle');
  private readonly restoreRetryFocus = injectRetryFocus(() => this.boardTitle());
  private readonly pullsHeading = viewChild<ElementRef<HTMLElement>>('pullsHeading');
  private readonly runsHeading = viewChild<ElementRef<HTMLElement>>('runsHeading');
  private readonly runLog = viewChild(BoardRunLog, { read: ElementRef<HTMLElement> });
  private ring: Arrival | null = null;
  private loadToken = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly board = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.board : null;
  });
  /**
   * The sprint as last loaded had no tasks, or there was no sprint (#1423 O6). Kept from the load, not from moves:
   * a task moved into the sprint from the risen backlog must not send the backlog, and the focus in it, elsewhere.
   */
  private readonly hadNoTasks = signal(false);
  /** The backlog sits in the tasks column under the empty strip. */
  protected readonly isLifted = computed(
    () => this.backlog() !== null && !this.compact() && this.board() !== null && this.hadNoTasks(),
  );
  /** Nothing to lift (no backlog on this tracker): the strip spans the board, PRs and runs share the row under it. */
  protected readonly isLean = computed(
    () => this.backlog() === null && !this.compact() && this.board() !== null && this.hadNoTasks(),
  );
  /** The backlog under the whole board: once loaded and not lifted, or under a board that failed to load. */
  protected readonly backlogBelow = computed(() => {
    const kind = this.state().kind;
    return this.backlog() !== null && (kind === 'failed' || (kind === 'ready' && !this.isLifted()));
  });
  /** A console-tracker project's current sprint as read; `null` on the GitHub board. */
  private readonly tracker = signal<TrackerSprintRead | null>(null);
  /** Tasks moved into the current sprint during this visit, shown at the end of their lane (#558). */
  private readonly arrivals = signal<readonly number[]>([]);
  /** A move of a current-sprint task that did not happen (#558): the error block at the top of the tasks. */
  protected readonly moveFailure = signal<FailedWrite | null>(null);
  protected readonly movable = computed(
    () => new Map((this.tracker()?.items ?? []).map((item) => [item.number, item] as const)),
  );
  // A tracker board's rows arrive in queue order (#456); GitHub's are sorted by number as before.
  protected readonly columns = computed(() =>
    arrivalsLast(
      statusColumnsOf(this.board()?.issues ?? [], this.tracker() === null ? 'number' : 'given'),
      this.arrivals(),
    ),
  );
  protected readonly pulls = computed(() => pullsByUrgency(this.board()?.pullRequests ?? []));
  /** A console-tracker task without a tier shows no mark (#1545); the legend then says what no mark means. */
  protected readonly hasUnsized = computed(
    () => this.board()?.issues.some((issue) => issue.tier === null) ?? false,
  );
  protected readonly visiblePulls = computed(() => this.visible(this.pulls(), 'pulls'));
  /** The current sprint's «N open» (#557), counted as the tracker counts a folder's (#561). */
  protected readonly openCount = computed(
    () => this.board()?.issues.filter((issue) => issue.state === 'open').length ?? 0,
  );
  /** The "CI" tile (#131): the most urgent state across the open pull requests. */
  protected readonly ci = computed(() => ciSummaryOf(this.board()?.pullRequests ?? []));
  protected readonly ciIcon = computed(() => SPRINT_CI_ICONS[this.ci().state]);
  protected readonly ciTone = computed((): StatTone => {
    const state = this.ci().state;
    return state === 'failure' ? 'danger' : state === 'success' ? 'success' : 'neutral';
  });
  protected readonly ciValue = computed(() => {
    const lang = this.lang();
    const { state, count } = this.ci();
    const key = `board.ci.summary.${state}`;
    const params = { n: localNumberOf(count, lang) };
    return this.transloco.translate(state === 'failure' ? pluralKeyOf(key, lang, count) : key, params);
  });
  /** A console-tracker project (#464): the tile and the runs section read its jobs, not the GitHub run log. */
  protected readonly isJobsBoard = computed(() => this.project().isOnConsoleTracker === true);
  /** The jobs tile's state; `unknown` until the jobs are read, or when they cannot be. */
  protected readonly jobsTileState = computed(() =>
    this.jobs.status() === 'ready' ? this.jobs.tile().state : 'unknown',
  );
  /**
   * Every runner that may serve the project is paused on a usage or rate limit (#571): the tile says so and until
   * when, unless a job is running anyway. Only the account's owner reads runners, so a member never sees it.
   */
  /** The caller owns the project's own account: Run now's hint on a failed first jobs read (#848). */
  protected readonly ownsAccount = computed(
    () => projectAccountRoleOf(this.runners.memberships(), this.project().accountId) === 'owner',
  );
  /** The sprint's cost (#1562), read for the account owner alone; a sprint without a run yet says nothing. */
  private readonly cost = inject(CostLoader);
  protected readonly showsCost = computed(() => {
    const state = this.cost.state();
    return state?.kind === 'error' || (state?.kind === 'ready' && state.cost.jobs > 0);
  });
  /** Only a console-tracker sprint has tasks the console knows; a project being switched to has none yet. */
  private readonly costSprint = computed(() =>
    this.ownsAccount() && this.state().kind === 'ready' ? (this.tracker()?.sprint?.number ?? null) : null,
  );
  /** The project's own account's runners: a slug is only unique inside an account (#847). */
  private readonly projectRunners = computed(() => this.runners.runnersOfAccount(this.project().accountId));
  /** Job runner names from the project's own account (#891); a runner of another account keeps the generic label. */
  protected readonly runnerNames = computed(
    () => new Map(this.projectRunners().map((runner) => [runner.id, runner.name] as const)),
  );
  protected readonly jobsPause = computed(() => projectPauseOf(this.projectRunners(), this.project().slug));
  /** The owner's paused line (#775): only when the Worker says this caller may Run now here, so it reads its runners. */
  protected readonly jobsPauseLine = computed((): JobsPauseLine | null => {
    const pause = this.jobsPause();
    return pause === null || !this.jobs.canRunNow()
      ? null
      : { reason: pause.reason, time: localTimeOf(pause.until, this.lang()) };
  });
  /** The runner D3 holds back from the project, for the owner's `other-owner-subscription` copy (#775). */
  protected readonly d3Runner = computed(() =>
    this.jobs.canRunNow() ? d3RunnerOf(this.projectRunners(), this.project().slug) : null,
  );
  /** The tile's state as shown: `paused` over everything but a running job. */
  protected readonly jobsTileShown = computed(() => {
    const state = this.jobsTileState();
    return this.jobsPause() !== null && state !== 'running' ? 'paused' : state;
  });
  /** The "Run log" tile (#132): the team as the plugin's `runstate` reads the run log, or the job queue (#464). */
  protected readonly teamIcon = computed(() => {
    if (this.isJobsBoard()) {
      const state = this.jobsTileShown();
      return state === 'paused'
        ? 'pause'
        : state === 'unknown'
          ? TEAM_RUN_ICONS.unknown
          : JOBS_TILE_ICONS[state];
    }
    return this.teamHint() === 'noRunLog'
      ? TEAM_RUN_ICONS.unknown
      : TEAM_RUN_ICONS[this.board()?.team.state ?? 'unknown'];
  });
  /** Why the run-log tile reads as it does (#202); the job queue tile has no such case. */
  protected readonly teamHint = computed(() =>
    this.isJobsBoard() ? null : (this.board()?.team.hint ?? null),
  );
  protected readonly teamHintText = computed(() => {
    this.lang();
    const hint = this.teamHint();
    return hint === null ? null : this.transloco.translate(`board.team.hint.${hint}`);
  });
  protected readonly teamTone = computed((): StatTone => {
    if (this.isJobsBoard()) {
      const state = this.jobsTileState();
      return state === 'failed' ? 'danger' : state === 'running' ? 'success' : 'neutral';
    }
    const state = this.board()?.team.state;
    if (this.teamHint() === 'noRunLog') {
      return 'neutral';
    }
    return state === 'failing' ? 'danger' : state === 'running' ? 'success' : 'neutral';
  });
  protected readonly teamValue = computed(() => {
    this.lang();
    const pause = this.jobsPause();
    if (this.isJobsBoard() && pause !== null && this.jobsTileShown() === 'paused') {
      return this.transloco.translate(`jobs.tile.paused.${pause.reason}`, {
        time: localTimeOf(pause.until, this.lang()),
      });
    }
    if (this.isJobsBoard()) {
      const state = this.jobsTileState();
      const tile = this.jobs.tile();
      const kind = tile.kind === null ? '' : this.transloco.translate(`jobs.kind.${tile.kind}`);
      return this.transloco.translate(`jobs.tile.${state}`, {
        kind,
        n: localNumberOf(tile.count, this.lang()),
      });
    }
    // A team that never ran is not «running»: the state stays, the tile says what is true (#202).
    return this.transloco.translate(
      this.teamHint() === 'noRunLog'
        ? 'board.team.none'
        : `board.team.${this.board()?.team.state ?? 'unknown'}`,
    );
  });
  /** What the runs tab counts: the job cards shown, plus the run log's latest runs on a GitHub-tracker project. */
  protected readonly runsCount = computed(
    () =>
      this.jobs.current().length +
      this.jobs.recent().length +
      (this.isJobsBoard() ? 0 : (this.board()?.team.recentRuns.length ?? 0)),
  );
  /** «Waiting for you»: the count the shell's badge shows; `null` until the first read answered. */
  protected readonly waiting = computed(() =>
    this.needsYou.refreshedAt() === null ? null : this.needsYou.countOf(this.project().slug),
  );
  protected readonly waitingValue = computed(() => {
    const lang = this.lang();
    const count = this.waiting();
    if (count === null) {
      return this.transloco.translate('board.stat.waitingUnknown');
    }
    if (count === 0) {
      return this.transloco.translate('board.stat.waitingNone');
    }
    return this.transloco.translate(pluralKeyOf('board.stat.waitingValue', lang, count), {
      n: localNumberOf(count, lang),
    });
  });
  protected readonly ciAria = computed(() => this.tileAria('board.stat.ci', this.ciValue(), 'pulls'));
  protected readonly teamAria = computed(() => {
    const aria = this.tileAria('board.stat.runs', this.teamValue(), 'runs');
    const hint = this.teamHintText();
    return hint === null ? aria : `${aria}. ${hint}`;
  });
  protected readonly waitingAria = computed(() =>
    this.tileAria('board.stat.waiting', this.waitingValue(), 'questions'),
  );
  protected readonly failure = computed(() => {
    const state = this.state();
    return state.kind === 'failed' ? state : null;
  });

  protected readonly demoDays = computed(() => {
    const dueOn = this.board()?.milestone?.dueOn ?? null;
    return dueOn === null ? 0 : daysUntilDemo(dueOn, new Date());
  });

  protected readonly demoLine = computed(() => {
    const lang = this.lang();
    const milestone = this.board()?.milestone;
    if (milestone === null || milestone === undefined || milestone.dueOn === null) {
      return '';
    }
    const date = localDayOf(demoDayOf(milestone.dueOn), lang);
    const days = daysUntilDemo(milestone.dueOn, new Date());
    if (days === 0) {
      return this.transloco.translate('board.demoToday', { date });
    }
    if (days > 0) {
      return this.transloco.translate(pluralKeyOf('board.demoIn', lang, days), { date, n: days });
    }
    return this.transloco.translate('board.demo', { date });
  });

  /** A 429 without a scheduled retry must not promise one. */
  protected readonly failureHintKey = computed(() => {
    const failed = this.failure();
    if (failed === null) {
      return '';
    }
    const manual = failed.failure === 'rate-limited' && failed.retryAt === null;
    return `board.error.${failed.failure}.${manual ? 'hintManual' : 'hint'}`;
  });

  protected readonly retryTime = computed(() => {
    const retryAt = this.failure()?.retryAt ?? null;
    return retryAt === null ? '' : localTimeOf(retryAt, this.lang());
  });

  constructor() {
    effect(() => {
      const slug = this.project().slug;
      untracked(() => {
        this.selectedLane.set(null);
        this.expanded.set(new Set());
        const remembered = this.persisted.projectState(slug)?.boardTab;
        this.tab.set(isBoardTab(remembered) ? remembered : 'tasks');
        this.state.set({ kind: 'loading' });
        void this.load(slug, true);
      });
    });
    // The project's queue (#464; every tracker since #775): watched while the board shows it, polled only while visible.
    effect((onCleanup) => {
      const slug = this.project().slug;
      untracked(() => {
        const stop = this.jobs.watch(slug);
        // Runner names for the cards; a member (or a failed read) leaves them unnamed, the cards show a short id.
        void this.runners.ready();
        onCleanup(stop);
      });
    });
    effect(() => {
      const slug = this.project().slug;
      const sprint = this.costSprint();
      untracked(() => {
        if (sprint === null) {
          this.cost.clear();
        } else {
          void this.cost.load(slug, { kind: 'sprint', sprint });
        }
      });
    });
    // A deep link's tab wins over the remembered one.
    effect(() => {
      const wanted = this.initialTab();
      if (isBoardTab(wanted)) {
        untracked(() => this.tab.set(wanted));
      }
    });
    let observer: ResizeObserver | null = null;
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') {
        return;
      }
      observer = new ResizeObserver(([entry]) => {
        if (entry !== undefined) {
          this.width.set(Math.round(entry.contentRect.width));
        }
      });
      observer.observe(this.host.nativeElement);
    });
    inject(BoardMoves)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        const current = this.tracker()?.sprint?.number;
        if (current === undefined) {
          return;
        }
        if (event.kind === 'moved') {
          this.onMoved(event.move, current);
        } else if (event.kind === 'reordered') {
          this.onReordered(event.item, current);
        } else if (event.item.sprint === current) {
          this.moveFailure.set(event.failed);
        }
      });
    inject(DestroyRef).onDestroy(() => {
      observer?.disconnect();
      this.ring?.clear();
      this.loadToken += 1;
      this.clearRetry();
    });
  }

  protected isExpanded(key: string): boolean {
    return this.expanded().has(key);
  }

  protected toggle(key: string): void {
    this.expanded.update((keys) => {
      const next = new Set(keys);
      if (!next.delete(key)) {
        next.add(key);
      }
      return next;
    });
  }

  protected visible<T>(items: readonly T[], key: string): readonly T[] {
    return visibleItemsOf(items, this.isExpanded(key) ? Infinity : BOARD_LIST_LIMIT);
  }

  /** The rows "Show more" added fade and rise as they come (the height does not animate, #506); a list not expanded animates nothing. */
  protected unfoldFrom(key: string): number | null {
    return this.isExpanded(key) ? BOARD_LIST_LIMIT : null;
  }

  protected hidden(items: readonly unknown[]): number {
    return hiddenCountOf(items);
  }

  /** Done is folded to its heading on a wide screen until shown (#275 §3); the switcher already hides it on a narrow one. */
  protected isFolded(status: string): boolean {
    return status === 'done' && !this.compact() && !this.isExpanded('done');
  }

  protected onTab(key: string | null): void {
    if (!isBoardTab(key)) {
      return;
    }
    this.tab.set(key);
    this.persisted.setBoardTab(this.project().slug, key);
  }

  /**
   * A tile's jump (#275 §6): on a narrow screen its tab opens and focus moves into the panel; on a wide one the list scrolls
   * into view if needed, gets the arrival ring and focus moves to its heading.
   */
  protected jumpTo(target: 'pr' | 'runs'): void {
    if (this.compact()) {
      this.onTab(target);
      this.tabs()?.select(target, { focusPanel: true });
      if (target === 'runs' && !this.isJobsBoard()) {
        // The tile reads the GitHub run log here (Q1 on #775), which sits under «Team jobs»: once the panel has focus,
        // the log is brought on screen, however tall the owner's jobs block above it is (#1042).
        afterNextRender(() => this.runLog()?.nativeElement.scrollIntoView({ block: 'start' }), {
          injector: this.injector,
        });
      }
      return;
    }
    const heading = (target === 'pr' ? this.pullsHeading() : this.runsHeading())?.nativeElement;
    if (heading === undefined) {
      return;
    }
    // The list is often on screen already: the ring (as for a #n deep link) is what says the tap did something.
    this.ring?.clear();
    this.ring = markArrival(heading.closest<HTMLElement>('tc-tab-panel') ?? heading, heading);
  }

  /**
   * The header's «Run» (#775, owners only): the runs open (the tab on a narrow screen) and focus lands on «What to
   * run», or on the «no runner» heading when there is no form.
   */
  protected goToRunNow(): void {
    if (this.compact()) {
      this.onTab('runs');
      this.tabs()?.select('runs');
    }
    afterNextRender(() => this.boardJobs()?.focusEntry(), { injector: this.injector });
  }

  protected openQuestions(): void {
    void this.router.navigateByUrl(spaceUrlOf(this.project().slug, 'questions'));
  }

  /**
   * "Move demo" by the sprint title (#218): the Commands panel's dialog, answered with a toast because the panel and
   * its result note are not on screen; the board reads the sprint again once the date moved.
   */
  protected async moveDemo(): Promise<void> {
    if (this.isMovingDemo()) {
      return;
    }
    this.isMovingDemo.set(true);
    try {
      const outcome = await this.sprintControls.moveDemo({
        slug: this.project().slug,
        name: this.project().name,
      });
      if (outcome === null) {
        return;
      }
      this.toaster.show([outcome.verb, outcome.detail].filter((text) => text !== null).join('. '));
      await this.load(this.project().slug, true);
    } finally {
      this.isMovingDemo.set(false);
    }
  }

  /**
   * "Ask the PM" (#219): the Commands panel's picker and form, answered with a toast; the board reads the sprint again
   * so the row shows «waiting for the PM».
   */
  protected async askPm(): Promise<void> {
    if (this.isAsking()) {
      return;
    }
    this.isAsking.set(true);
    try {
      const outcome = await this.requestChange.ask({ slug: this.project().slug, name: this.project().name });
      if (outcome === null) {
        return;
      }
      this.toaster.show([outcome.verb, outcome.detail].filter((text) => text !== null).join('. '));
      await this.load(this.project().slug, true);
    } finally {
      this.isAsking.set(false);
    }
  }

  protected async retryMove(): Promise<void> {
    const failed = this.moveFailure();
    if (failed !== null) {
      this.moveFailure.set(null);
      await failed.retry();
    }
  }

  /** Refresh after a conflict or a vanished task: the sprint is read again. */
  protected refreshAfterFailure(): void {
    this.moveFailure.set(null);
    void this.load(this.project().slug, false);
  }

  /** A task left the current sprint or joined it (#558): the lanes, counts and tiles follow without a reload. */
  private onMoved(move: ItemMove, current: number): void {
    const read = this.tracker();
    const board = this.board();
    if (!movesSection(move, current) || read === null || board === null) {
      return;
    }
    this.moveFailure.set(null);
    const items = itemsAfterMove(move, current, read.items, {
      root: this.host.nativeElement,
      injector: this.injector,
      fallback: () => this.host.nativeElement.querySelector<HTMLElement>('.board__title'),
      arrivals: this.arrivals,
    });
    this.tracker.set({ ...read, items });
    this.state.set({ kind: 'ready', board: { ...board, ...trackerSprintPartOf(read.sprint, items) } });
  }

  /** A current-sprint task took another place in its lane (#456): the lane follows, focus stays on its ⋯. */
  private onReordered(item: ItemDto, current: number): void {
    const read = this.tracker();
    const board = this.board();
    if (item.sprint !== current || read === null || board === null) {
      return;
    }
    this.moveFailure.set(null);
    const items = placedInLane(read.items, item);
    this.arrivals.update((arrivals) => arrivals.filter((n) => n !== item.number));
    this.tracker.set({ ...read, items });
    this.state.set({ kind: 'ready', board: { ...board, ...trackerSprintPartOf(read.sprint, items) } });
    const root = this.host.nativeElement;
    focusAfterRender(() => elementRefOf(moveButtonOf(root, item.number)), { injector: this.injector });
  }

  /** Retry: the owner's action, so it may earn one more automatic retry. */
  async reload(): Promise<void> {
    await this.retry(true);
    this.restoreRetryFocus();
  }

  protected laneName(status: string): string {
    this.lang();
    return laneNameOf(status, (key) => this.transloco.translate(key));
  }

  private tileAria(labelKey: string, value: string, target: TileTarget): string {
    this.lang();
    return this.transloco.translate('board.tile.openAria', {
      label: this.transloco.translate(labelKey),
      value,
      target: this.transloco.translate(`board.tile.target.${target}`),
    });
  }

  private async retry(mayAutoRetry: boolean): Promise<void> {
    this.state.set({ kind: 'loading' });
    await this.load(this.project().slug, mayAutoRetry);
  }

  /** `mayAutoRetry`: a 429 schedules one automatic retry, which itself may not schedule another. */
  private async load(slug: string, mayAutoRetry: boolean): Promise<void> {
    const token = ++this.loadToken;
    this.clearRetry();
    try {
      const { board, tracker } = await this.boardOf(slug);
      if (token === this.loadToken) {
        this.tracker.set(tracker);
        this.arrivals.set([]);
        this.hadNoTasks.set(board.milestone === null || board.issues.length === 0);
        this.state.set({ kind: 'ready', board });
      }
    } catch (error: unknown) {
      if (token !== this.loadToken) {
        return;
      }
      const failed = this.failureOf(error);
      const retryAt = mayAutoRetry ? failed.retryAt : null;
      this.state.set({ kind: 'failed', failure: failed.failure, retryAt, settingsUrl: failed.settingsUrl });
      if (retryAt !== null) {
        // At most one automatic retry per load or Retry tap; a second 429 leaves only the Retry button.
        this.retryTimer = setTimeout(() => void this.retry(false), retryAt - Date.now());
      }
    }
  }

  /**
   * A console-tracker project's sprint and its tasks come from the tracker (#556), so moves made in the console show
   * here; its pull requests (and the run log, unused beside the jobs) still come from `/sprint`.
   */
  private async boardOf(
    slug: string,
  ): Promise<{ board: SprintBoardModel; tracker: TrackerSprintRead | null }> {
    if (!this.isJobsBoard()) {
      return { board: await this.api.current(slug), tracker: null };
    }
    const [board, tracker] = await Promise.all([this.api.current(slug), this.trackerSprint(slug)]);
    return { board: { ...board, ...trackerSprintPartOf(tracker.sprint, tracker.items) }, tracker };
  }

  /** Open and closed items of the current sprint (Done is a lane, as on #18), every page of them. */
  private async trackerSprint(slug: string): Promise<TrackerSprintRead> {
    const current = currentSprintOf(trackerValueOf(await this.items.sprints(slug)));
    if (current === null) {
      return { sprint: null, items: [] };
    }
    const query = { sprint: String(current.number), state: 'all' };
    const items = trackerValueOf(await this.items.items(slug, query, true));
    return { sprint: current, items: items.filter((item) => item.sprint === current.number) };
  }

  private failureOf(error: unknown): BoardLoadFailure {
    if (error instanceof TrackerBoardReadError) {
      return {
        failure: error.reason === 'offline' ? 'offline' : 'unavailable',
        retryAt: null,
        settingsUrl: null,
      };
    }
    if (!(error instanceof HttpErrorResponse)) {
      // A bad response shape, or a bug: the board shows the generic failure and the error handler gets the cause.
      if (!(error instanceof UnexpectedSprintResponse)) {
        this.errors.handleError(error);
      }
      return { failure: 'unavailable', retryAt: null, settingsUrl: null };
    }
    const { kind, problem } = httpFailureOf(error, BOARD_FAILURES);
    switch (kind) {
      case 'rate-limited':
        return {
          failure: kind,
          retryAt: Date.now() + retryDelaySeconds(problem?.retryAfterSeconds ?? null) * 1000,
          settingsUrl: null,
        };
      case 'permission-not-accepted':
        return {
          failure: kind,
          retryAt: null,
          settingsUrl: problem === null ? null : permissionSettingsUrlOf(problem.extensions),
        };
      default:
        return { failure: kind, retryAt: null, settingsUrl: null };
    }
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}
