import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
  viewChild,
  viewChildren,
  type TemplateRef,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import {
  AnsweredItem,
  AnsweredItems,
  answeredKeyOf,
  BOARD_RUNS_QUERY,
  NeedsYouCounts,
  needsYouSetupOf,
  projectBoardRouteOf,
  projectActionsRouteOf,
  projectSetupRouteOf,
  ProjectsStore,
  spaceUrlOf,
} from '@console/entities/project';
import { rewriteRecommendedArrival, type QuestionArrival } from '@console/entities/push';
import {
  answerStampOf,
  githubIssueUrlOf,
  isOptionCard,
  QuestionActionsDrift,
  QuestionBudgetStop,
  QuestionCard,
  QuestionConcurrencyStop,
  QuestionItem,
  QuestionOrchestrationWait,
  QuestionProjectProblem,
  QuestionProjectSetup,
  QuestionsApi,
  QuestionStalledJob,
  STAMP_HOLD_MS,
  type AnswerQueueSource,
} from '@console/entities/question';
import {
  AnswerGiven,
  answerAnnouncementOf,
  AnswerQuestion,
  decidedLineOf,
} from '@console/features/answer-question';
import { ProjectStops } from '@console/features/stop-account';
import { BudgetStop } from '@console/features/budget-stop';
import {
  DesignViewer,
  QuestionDesignPreviews,
  type DesignOpenRequest,
} from '@console/features/design-viewer';
import { OrchestrationWait } from '@console/features/orchestration';
import { StalledJob } from '@console/features/run-now';
import type { RunNowKind } from '@console/entities/job';
import { teamLimitsLinkOf } from '@console/entities/team-config';
import { TeamStatusStore } from '@console/entities/team-run';
import {
  localDayOf,
  localShortDayOf,
  localTimeOf,
  TranslocoPipe,
  TranslocoService,
} from '@console/shared/i18n';
import {
  type Arrival,
  Banner,
  Button,
  Callout,
  CardStamp,
  Chip,
  type ChipTone,
  ColumnStacks,
  type IconName,
  type DialogRef,
  Icon,
  leave,
  markArrival,
  Receipt,
  Seal,
  injectRetryFocus,
  staggerIndex,
  StateBlock,
} from '@console/shared/ui';
import { safeGitHubUrl } from '@console/shared/utils';
import type { AnswerCommand, NeedsYouProjectRef, Section } from '@shared/contracts';
import { PERMISSION_NOT_ACCEPTED_PROBLEM, problemSlugOf } from '@shared/contracts';

import { CaughtUpTeams } from './caught-up-teams';
import { teamHoldOf, type TeamHold } from './team-hold';

export { STAMP_HOLD_MS };

const KNOWN_PROBLEMS: ReadonlySet<string> = new Set([
  'github-app-not-installed',
  PERMISSION_NOT_ACCEPTED_PROBLEM,
  'project-config-invalid',
  'github-rate-limit',
]);

const CHIP_TONES: Readonly<Record<CardStamp, ChipTone>> = {
  positive: 'success',
  negative: 'danger',
  neutral: 'neutral',
};

// A glyph beside the word, so the status never rests on colour alone.
const STATUS_ICONS: Readonly<Record<CardStamp, IconName>> = {
  positive: 'check',
  negative: 'x',
  neutral: 'minus',
};

type LoadState = 'loading' | 'ready' | 'error';

/** Where an empty list sends the owner next (#1423 O5): the label's catalogue key and an in-app link. */
export interface QuestionsEmptyAction {
  readonly labelKey: string;
  readonly route: string | readonly string[];
}

/** #1323 slice 4: an arrival by the push button, with the item's revision as the list held it before the re-read. */
interface RecommendedArrival {
  readonly seenRevision: string | null;
}

interface Row {
  readonly key: string;
  readonly item: QuestionItem;
  /** Set once the owner answered from this device; while `stamping`, the card still shows with the stamp. */
  readonly answer: AnsweredItem | null;
  readonly stamping: boolean;
  /** Playing its batch exit (#248): the stagger place passed to `.m-leave-slide`'s `--i`, capped; `null` otherwise. */
  readonly leaveIndex: number | null;
}

/**
 * The owner's waiting items as answerable cards: every active project's ("Needs you", no `project`) or one
 * project's (its Questions section), in the read model's order — inbox order, then project, then number. An
 * answered card is stamped, then folds into a receipt that stays while GitHub still lists the issue.
 */
@Component({
  selector: 'tc-question-list',
  imports: [
    AnswerQuestion,
    CaughtUpTeams,
    Banner,
    BudgetStop,
    Button,
    Callout,
    Chip,
    ColumnStacks,
    Icon,
    NgTemplateOutlet,
    OrchestrationWait,
    QuestionCard,
    QuestionDesignPreviews,
    Receipt,
    RouterLink,
    Seal,
    StalledJob,
    StateBlock,
    TranslocoPipe,
  ],
  templateUrl: './question-list.html',
  styleUrl: './question-list.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-question-list' },
})
export class QuestionList implements AnswerQueueSource {
  private readonly api = inject(QuestionsApi);
  private readonly answeredItems = inject(AnsweredItems);
  private readonly transloco = inject(TranslocoService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly restoreRetryFocus = injectRetryFocus();
  private readonly projects = inject(ProjectsStore);
  protected readonly stops = inject(ProjectStops);
  private readonly viewer = inject(DesignViewer);
  private readonly router = inject(Router);
  private readonly needsYouCounts = inject(NeedsYouCounts);
  private readonly teamStatus = inject(TeamStatusStore);
  /** The cards' answer controls: the push button's arrival opens its confirmation on one of them (#1323). */
  private readonly answerControls = viewChildren(AnswerQuestion);

  /** One project's questions; without it, every active project's. */
  readonly project = input<NeedsYouProjectRef | null>(null);
  /** The item a notification opened (#36): scrolled to, ringed and focused once the list is shown. */
  readonly arrival = input<QuestionArrival | null>(null);
  /** Only these inbox sections (the Designs and demo screen, #20); `null` lists every section. */
  readonly sections = input<readonly Section[] | null>(null);
  /** Passed to every card: set, bodies render as sanitised markdown with a preview (#20). */
  readonly embedOrigins = input<readonly string[] | null>(null);
  /** Copy for a screen that lists a subset; already translated. Empty strings keep the Questions copy. */
  readonly listLabel = input('');
  readonly emptyTitle = input('');
  readonly emptyHint = input('');
  /** The empty list's one next action (#1423 O5); `null` offers the project's PM chat. */
  readonly emptyAction = input<QuestionsEmptyAction | null>(null);
  /** Answered items fold into receipts here; the Demo screen lists only what still waits (#328). */
  readonly showReceipts = input(true);
  /**
   * #1323: the caller may not answer this project's items (a member of its account): every card is read-only. On
   * «Ждут вас» the server's `canManage` per project decides instead.
   */
  readonly readOnly = input(false);
  /** Projects of «Ждут вас» whose items this caller may not answer (`canManage: false`). */
  private readonly readOnlySlugs = signal<ReadonlySet<string>>(new Set());
  /** #1323: «Ещё ждут: n — ответить по очереди» on a receipt: the queue, starting after that item. */
  readonly queueRequested = output<QuestionItem>();
  /** How many reads of the list have succeeded; the queue tells a fresh read from the one it opened over. */
  readonly loads = signal(0);
  /** The projects the last successful read covered: an item of another one is unknown, not gone. */
  readonly readSlugs = signal<ReadonlySet<string>>(new Set());
  /** The receipt of the last answer given on this list: it offers the queue for the rest. */
  protected readonly lastAnsweredKey = signal<string | null>(null);

  protected readonly state = signal<LoadState>('loading');
  private readonly items = signal<readonly QuestionItem[]>([]);
  protected readonly problems = signal<readonly QuestionProjectProblem[]>([]);
  protected readonly setups = signal<readonly QuestionProjectSetup[]>([]);
  /** Teams the month's budget stopped (#684): one row each, with Resume this month and Raise budget. */
  protected readonly budgetStops = signal<readonly QuestionBudgetStop[]>([]);
  /** Needs-you "Open limits" (#688): the project's Settings › Team at the budget. */
  protected readonly limitsLinkOf = teamLimitsLinkOf;
  protected readonly boardLinkOf = projectBoardRouteOf;
  protected readonly boardRunsQuery = BOARD_RUNS_QUERY;
  /** Projects whose queued jobs the account's entitlement keeps from starting (#746): one plain row each. */
  protected readonly concurrencyStops = signal<readonly QuestionConcurrencyStop[]>([]);
  /** Actions projects whose workflow drifted (#874): one row each, to the project's Actions setup page. */
  protected readonly actionsDrifts = signal<readonly QuestionActionsDrift[]>([]);
  /** Console runs that wait for the owner (#1035): one row each, with Continue. */
  protected readonly orchestrationWaits = signal<readonly QuestionOrchestrationWait[]>([]);
  /** Run-now orchestrator jobs the runner's stall watcher gave up on (#1320): one row each, with Run again. */
  protected readonly stalledJobs = signal<readonly QuestionStalledJob[]>([]);
  protected readonly omitted = signal<readonly NeedsYouProjectRef[]>([]);
  private readonly stamping = signal<ReadonlySet<string>>(new Set());
  /** Batch-approved rows playing their exit (#248): key → stagger place; gone from here once the exit ends. */
  private readonly leavingBatch = signal<ReadonlyMap<string, number>>(new Map());
  /** One `leave()` cancel per key mid-exit, run on destroy so a timer never fires into a dead component. */
  private readonly leaveCancels = new Map<string, () => void>();
  protected readonly announcement = signal('');
  protected readonly refreshFailed = signal(false);
  /** The number a notification led to that the list no longer has (answered or closed on GitHub meanwhile). */
  protected readonly goneNumber = signal<number | null>(null);
  protected readonly goneUrl = computed(() => {
    const number = this.goneNumber();
    const project = this.project();
    if (number === null || project === null) {
      return null;
    }
    const answered = this.answeredItems.get(project.slug, number);
    const repo = this.projects.bySlug(project.slug)?.repo;
    return (
      safeGitHubUrl(answered?.url ?? null) ?? (repo === undefined ? null : githubIssueUrlOf(repo, number))
    );
  });
  /** The item whose design the viewer shows with its answers; `null` when the viewer is closed or read-only. */
  protected readonly viewerItem = signal<QuestionItem | null>(null);
  private readonly viewerActions = viewChild.required<TemplateRef<unknown>>('viewerActions');
  private viewerRef: DialogRef<void> | null = null;
  private handledArrival: number | null = null;
  /** A push button's arrival is being read again; a repeat of the same tap meanwhile changes nothing. */
  private isArrivingRecommended = false;
  private ring: Arrival | null = null;
  private loadToken = 0;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  protected readonly isAllProjects = computed(() => this.project() === null);
  private readonly shownItems = computed(() => {
    const sections = this.sections();
    const items = this.items();
    return sections === null ? items : items.filter((item) => sections.includes(item.section));
  });
  protected readonly rows = computed<Row[]>(() =>
    this.shownItems().flatMap((item): Row[] => {
      const key = answeredKeyOf(item.project.slug, item.number);
      const answer = this.answeredItems.get(item.project.slug, item.number) ?? null;
      // Approved in a batch (#220): the batch's own receipt says what happened, not a card here — except while
      // `foldOutBatch` plays its exit (#248), so the card can slide off instead of vanishing at once.
      if (answer?.batch === true) {
        const leaveIndex = this.leavingBatch().get(key);
        if (leaveIndex === undefined) {
          return [];
        }
        return [{ key, item, answer, stamping: false, leaveIndex }];
      }
      return [{ key, item, answer, stamping: this.stamping().has(key), leaveIndex: null }];
    }),
  );
  protected readonly visibleRows = computed(() =>
    this.showReceipts()
      ? this.rows()
      : this.rows().filter((row) => row.answer === null || row.stamping || row.leaveIndex !== null),
  );
  protected readonly waiting = computed(() => this.rows().filter((row) => row.answer === null));
  /** The items still waiting for an answer from this device, once the list is read (the batch entry reads them). */
  readonly waitingItems = computed<readonly QuestionItem[]>(() =>
    this.state() === 'ready' ? this.waiting().map((row) => row.item) : [],
  );
  /**
   * #1323: what «Ответить по очереди» takes, in the list's order — the waiting items this caller may answer. Empty
   * until the list is read, and for a member, who answers nothing.
   */
  readonly queueItems = computed<readonly QuestionItem[]>(() =>
    this.waitingItems().filter((item) => !this.isReadOnly(item)),
  );
  /** Projects that need the owner outside a card: a setup to finish, or an inbox that could not be read (#205). */
  protected readonly attentionCount = computed(
    () =>
      this.setups().length +
      this.problems().length +
      this.budgetStops().length +
      this.concurrencyStops().length +
      this.actionsDrifts().length +
      this.orchestrationWaits().length +
      this.stalledJobs().length,
  );
  /**
   * Needs you's summary line, «Ждут ответа: n · проектов: k» (#1549: the page header's subtitle, no longer a band in
   * the list): the waiting count and the projects that need the owner, once the list is read; `null` on one project's
   * list and while nothing waits.
   */
  readonly lead = computed<{ readonly n: number; readonly k: number } | null>(() =>
    this.state() === 'ready' && this.isAllProjects() && this.waiting().length > 0
      ? { n: this.waiting().length, k: this.projectCount() }
      : null,
  );
  /** The lead's project count: projects with a waiting card and projects with a row above the cards alike. */
  protected readonly projectCount = computed(
    () =>
      new Set([
        ...this.waiting().map((row) => row.item.project.slug),
        ...this.setups().map((setup) => setup.project.slug),
        ...this.problems().map((problem) => problem.project.slug),
        ...this.budgetStops().map((stop) => stop.project.slug),
        ...this.concurrencyStops().map((stop) => stop.project.slug),
        ...this.actionsDrifts().map((drift) => drift.project.slug),
        ...this.orchestrationWaits().map((wait) => wait.project.slug),
        ...this.stalledJobs().map((stalled) => stalled.project.slug),
      ]).size,
  );
  protected readonly omittedNames = computed(() =>
    this.omitted()
      .map((project) => project.name)
      .join(', '),
  );

  /** «Ждут вас» with nothing waiting (#1423 C1): the caught-up panel instead of a lead line. */
  protected readonly isCaughtUp = computed(() => this.isAllProjects() && this.waiting().length === 0);
  /** One project's unfinished setup, from the shell's Needs-you poll (#1423 C3); `null` when set up or unknown. */
  protected readonly projectSetup = computed(() => {
    const project = this.project();
    const setup = project === null ? null : needsYouSetupOf(this.needsYouCounts, project.slug);
    // The poll passes the server's link as is; only a github.com page is linked.
    return setup == null ? null : { url: safeGitHubUrl(setup.url) };
  });
  /**
   * One project's team at a standstill (#1423 C3), from the status its space reads for the paused banner; `null` while
   * it runs, before that read, or for another project than the one read.
   */
  protected readonly teamHold = computed(() => {
    const project = this.project();
    return project === null || this.teamStatus.slug() !== project.slug
      ? null
      : teamHoldOf(this.teamStatus.status()?.state, this.teamStatus.status()?.consoleTeam);
  });
  /** Whether the poll has read the project's health yet: until then the empty copy claims nothing about the team. */
  protected readonly isHealthKnown = computed(() => this.needsYouCounts.refreshedAt() !== null);
  /**
   * «Команды работают» only once both reads say so (#1423 S9b): the poll knows the project's health and this project's
   * team status was read, is current and says it runs. Before that read, after a failed one, or for another project
   * the empty list keeps the neutral hint.
   */
  protected readonly isTeamAtWork = computed(() => {
    const project = this.project();
    return (
      this.isHealthKnown() &&
      project !== null &&
      this.teamStatus.slug() === project.slug &&
      this.teamStatus.problem() === null &&
      this.teamStatus.status()?.state === 'running' &&
      // #1545: an idle console-tracker team, or one without a runner online, is not at work.
      this.teamHold() === null
    );
  });
  /** The empty list's one next action: the caller's, else the project's PM chat for someone who may write it. */
  protected readonly shownEmptyAction = computed<QuestionsEmptyAction | null>(() => {
    const project = this.project();
    if (this.emptyAction() !== null || project === null || this.readOnly()) {
      return this.emptyAction();
    }
    return {
      labelKey: 'questions.empty.writePm',
      route: spaceUrlOf(project.slug, 'chat'),
    };
  });

  constructor() {
    effect(() => {
      const project = this.project();
      untracked(() => {
        this.items.set([]);
        this.state.set('loading');
        void this.load(project);
      });
    });
    effect(() => {
      const arrival = this.arrival();
      if (arrival === null || this.state() !== 'ready' || arrival.id === this.handledArrival) {
        return;
      }
      untracked(() => {
        this.handledArrival = arrival.id;
        if (arrival.recommended) {
          void this.arriveRecommended(arrival.number);
        } else {
          this.arrive(arrival.number);
        }
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.viewerRef?.close();
      this.ring?.clear();
      this.loadToken += 1;
      this.timers.forEach((timer) => clearTimeout(timer));
      this.leaveCancels.forEach((cancel) => cancel());
      this.leaveCancels.clear();
    });
  }

  async reload(): Promise<void> {
    await this.load(this.project());
  }

  /**
   * The batch dialog just closed with these approved (#248): their cards are still here (`rows()` kept them while
   * `leavingBatch` holds the key) and slide off in a short stagger — a plain fade under reduced motion — before
   * `rows()` drops them and the list closes up. Order is the stagger order; a row already gone from the DOM (the
   * project switched under it) drops at once.
   */
  foldOutBatch(items: readonly QuestionItem[]): void {
    const keys = items.map((item) => answeredKeyOf(item.project.slug, item.number));
    if (keys.length === 0) {
      return;
    }
    this.leavingBatch.set(new Map(keys.map((key, index) => [key, staggerIndex(index)])));
    afterNextRender(() => this.playBatchExit(keys), { injector: this.injector });
  }

  private playBatchExit(keys: readonly string[]): void {
    const host = this.host.nativeElement;
    for (const key of keys) {
      const element = host.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
      if (element === null) {
        this.dropBatchRow(key);
        continue;
      }
      this.leaveCancels.set(
        key,
        leave(element, () => this.dropBatchRow(key), 'm-leave-slide'),
      );
    }
  }

  private dropBatchRow(key: string): void {
    this.leaveCancels.delete(key);
    this.leavingBatch.update((map) => {
      if (!map.has(key)) {
        return map;
      }
      const next = new Map(map);
      next.delete(key);
      return next;
    });
  }

  protected async retry(): Promise<void> {
    await this.reload();
    this.restoreRetryFocus();
  }

  protected toneOf(command: AnswerCommand): CardStamp {
    return answerStampOf(command);
  }

  /** The waiting count a receipt offers the queue for: only once two or more remain (one is a card, not a queue). */
  protected moreWaitingOf(row: Row): number | null {
    const count = this.queueItems().length;
    return row.key === this.lastAnsweredKey() && count >= 2 ? count : null;
  }

  /**
   * Where focus goes when the queue closes and its button is gone (nothing left to queue): the empty state, else the
   * list itself (UX spec §8; the lead line is the page header's subtitle since #1549).
   */
  focusLead(): void {
    const host = this.host.nativeElement;
    const target = host.querySelector<HTMLElement>('[data-testid="empty"], .questions__list') ?? host;
    if (!target.hasAttribute('tabindex')) {
      target.tabIndex = -1;
    }
    target.focus();
  }

  /** «В релиз · 16.10» on a release card answered /go (#361); no other answer gets a seal. */
  protected sealOf(row: Row): string | null {
    if (row.item.section !== 'release' || row.answer?.command !== 'go') {
      return null;
    }
    return this.transloco.translate('questions.seal.release', {
      date: localShortDayOf(row.answer.answeredAt),
    });
  }

  protected receiptUrl(answer: AnsweredItem): string | null {
    return safeGitHubUrl(answer.url);
  }

  protected timeOf(answer: AnsweredItem): string {
    return localTimeOf(answer.answeredAt, this.transloco.getActiveLang());
  }

  protected chipToneOf(command: AnswerCommand): ChipTone {
    return CHIP_TONES[answerStampOf(command)];
  }

  protected statusIconOf(command: AnswerCommand): IconName {
    return STATUS_ICONS[answerStampOf(command)];
  }

  protected statusOf(command: AnswerCommand): string {
    return this.transloco.translate(`answer.receipt.status.${command}`);
  }

  /** #1323: a member's card offers no answer; the card says who decides. */
  protected isReadOnly(item: QuestionItem): boolean {
    return this.readOnly() || this.readOnlySlugs().has(item.project.slug);
  }

  /**
   * The answer controls stay on a stamping option card (#1323): the owner's choices are what the stamp seals, so they
   * do not vanish under it. Every other card drops its controls at once, as before.
   */
  protected hasControls(row: Row): boolean {
    return row.answer === null || (row.stamping && isOptionCard(row.item));
  }

  /** #1323: an option card's receipt says what was decided: «Как рекомендовано» or what changed. */
  protected decidedOf(answer: AnsweredItem): string | null {
    const changes = answer.decided?.changes;
    if (changes === undefined) {
      return null;
    }
    const line = decidedLineOf(changes);
    return this.transloco.translate(line.key, line.params);
  }

  protected problemReason(problem: QuestionProjectProblem): string {
    const slug = problemSlugOf(problem.problem.type) ?? problem.problem.type;
    return this.transloco.translate(`questions.problem.${KNOWN_PROBLEMS.has(slug) ? slug : 'other'}`);
  }

  /** A failure reads as an alert, missing runners as offline, an idle team as a clock, a pause as a pause. */
  protected holdIconOf(hold: TeamHold): IconName {
    switch (hold) {
      case 'failing':
        return 'alert';
      case 'runnerOffline':
      case 'noRunner':
        return 'offline';
      case 'idle':
      case 'runnerLimited':
        return 'clock';
      default:
        return 'pause';
    }
  }

  protected settingsLinkOf(slug: string): readonly string[] {
    return projectSetupRouteOf(slug);
  }

  protected actionsLinkOf(slug: string): readonly string[] {
    return projectActionsRouteOf(slug);
  }

  /** Jobs fail on a missing, unsupported or modified file; an older one still runs and only wants updating. */
  protected isDriftBroken(drift: QuestionActionsDrift): boolean {
    return drift.drift !== 'outdated' && drift.drift !== 'release';
  }

  /** The stored judgement can be stale, so the row says when it was made; the page checks again on entry. */
  protected driftCheckedOf(drift: QuestionActionsDrift): string {
    const lang = this.transloco.getActiveLang();
    return this.transloco.translate('needsYou.attention.actionsDrift.checked', {
      day: localDayOf(drift.checkedAt, lang),
      time: localTimeOf(drift.checkedAt, lang),
    });
  }

  /**
   * «Запустить снова» queued a job (#1320 S3): the list says so, reads Needs you again (the row goes once the newer job
   * exists), and focus moves from the vanished button to the next row's first action, else to the attention list,
   * else (no attention row left) to the empty state, else the list.
   */
  protected async onStalledQueued(kind: RunNowKind, slug: string): Promise<void> {
    const host = this.host.nativeElement;
    const rows = [...host.querySelectorAll<HTMLElement>('[data-testid="project-attention"] > li')];
    const at = rows.findIndex(
      (row) => row.querySelector(`[data-testid="stalled-job"][data-project="${CSS.escape(slug)}"]`) !== null,
    );
    this.announcement.set(
      this.transloco.translate('jobs.runNow.queued', {
        kind: this.transloco.translate(`jobs.kind.${kind}`),
      }),
    );
    await this.reload();
    afterNextRender(
      () => {
        const list = host.querySelector<HTMLElement>('[data-testid="project-attention"]');
        const next = list?.querySelectorAll<HTMLElement>(':scope > li')[Math.max(at, 0)];
        const action = next?.querySelector<HTMLElement>('button, a[href]') ?? null;
        // The queued row may have been the last attention row: the list is then gone, and focus must not fall to body.
        const target =
          action ??
          list ??
          host.querySelector<HTMLElement>('[data-testid="empty"], .questions__list') ??
          host;
        if (target !== action && target !== list && !target.hasAttribute('tabindex')) {
          target.tabIndex = -1;
        }
        target.focus();
      },
      { injector: this.injector },
    );
  }

  /**
   * A design card's preview or «Все экраны»: the viewer on that screen or mode, with the card's answers in its
   * footer while the item still waits. Closing it returns focus to the preview that opened it.
   */
  protected openDesign(row: Row, request: DesignOpenRequest): void {
    this.viewerRef?.close();
    const { item } = row;
    const isWaiting = row.answer === null;
    this.viewerItem.set(isWaiting ? item : null);
    const ref = this.viewer.open({
      slug: item.project.slug,
      issue: item.number,
      title: item.context?.summary ?? item.title,
      ...(isWaiting ? { actions: this.viewerActions() } : {}),
      ...request,
    });
    this.viewerRef = ref;
    ref.closed.subscribe(() => {
      if (this.viewerRef === ref) {
        this.viewerRef = null;
        this.viewerItem.set(null);
      }
    });
  }

  /** Answered from the viewer: it closes, and the card stamps and folds as if answered on the card (#276 §6). */
  protected onAnsweredInViewer(given: AnswerGiven): void {
    this.viewerRef?.close();
    this.onAnswered(given, true);
  }

  protected onRefreshFromViewer(): void {
    this.viewerRef?.close();
    void this.reload();
  }

  /** `isFromViewer`: focus was in the viewer that just closed, so it continues from the receipt as well. */
  protected onAnswered(given: AnswerGiven, isFromViewer = false): void {
    const { item } = given;
    const key = answeredKeyOf(item.project.slug, item.number);
    const page = this.host.nativeElement.ownerDocument;
    const active = page.activeElement;
    const rowElement = this.host.nativeElement.querySelector(`[data-row="${CSS.escape(key)}"]`);
    // Focus inside the card (or already dropped to the page by a removed control) continues from the receipt.
    const hadFocus =
      isFromViewer || active === null || active === page.body || (rowElement?.contains(active) ?? false);
    this.announcement.set(
      answerAnnouncementOf(given, (key, params) => this.transloco.translate(key, params)),
    );
    this.lastAnsweredKey.set(key);
    this.stamping.update((keys) => new Set(keys).add(key));
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.stamping.update((keys) => {
        const next = new Set(keys);
        next.delete(key);
        return next;
      });
      if (hadFocus) {
        // The card and its focused button are gone; keyboard users continue from the receipt.
        afterNextRender(
          () =>
            this.host.nativeElement
              .querySelector<HTMLElement>(`[data-receipt="${CSS.escape(key)}"]`)
              ?.focus(),
          { injector: this.injector },
        );
      }
    }, STAMP_HOLD_MS);
    this.timers.add(timer);
  }

  /**
   * #1323 slice 4: the push button «Как рекомендовано» led here (`…/questions/recommended#n`). The URL becomes
   * `…/questions#n` at once, so a reload or back never asks again; the item is read again; then its card arrives as
   * after a tap and, if it is still the same option card this owner answers, the confirmation of the recommended answer
   * opens on it. Gone: the gone note. Changed since the list read it: «Вопрос изменился», no confirmation. A member's
   * card, a card that is no option card or a re-read that failed: the card alone. Nothing here writes.
   */
  private async arriveRecommended(number: number): Promise<void> {
    const project = this.project();
    if (project === null) {
      this.arrive(number);
      return;
    }
    if (this.isArrivingRecommended) {
      return;
    }
    this.isArrivingRecommended = true;
    try {
      const seen = this.rows().find((row) => row.item.number === number)?.item;
      const seenRevision =
        seen !== undefined && isOptionCard(seen) ? (seen.ownerQuestionsRevision ?? null) : null;
      await rewriteRecommendedArrival(this.router, project.slug, number);
      await this.reload();
      this.arrive(number, this.refreshFailed() ? undefined : { seenRevision });
    } finally {
      this.isArrivingRecommended = false;
    }
  }

  /** The answer controls of a card on this list (not the design viewer's copy), or `null` when it has none. */
  private answerControlOf(item: QuestionItem): AnswerQuestion | null {
    return (
      this.answerControls().find(
        (control) =>
          control.item().project.slug === item.project.slug && control.item().number === item.number,
      ) ?? null
    );
  }

  /**
   * A notification's item: its card (focus on the title), its receipt when answered from here, or a note that it
   * no longer waits. This overrides the shell's scroll restore, which leaves a screen opened with a fragment alone.
   * From the push button (`recommended`), the card's primary button takes the focus instead and the confirmation opens
   * over it, so closing the sheet returns there (UX spec §8).
   */
  private arrive(number: number, recommended?: RecommendedArrival): void {
    const row = this.rows().find((candidate) => candidate.item.number === number);
    this.goneNumber.set(row === undefined ? number : null);
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        let target: HTMLElement | null;
        let focus: HTMLElement | null;
        let element: HTMLElement | null = null;
        if (row === undefined) {
          target = focus = host.querySelector<HTMLElement>('[data-testid="push-gone"]');
        } else {
          element = host.querySelector<HTMLElement>(`[data-row="${CSS.escape(row.key)}"]`);
          const receipt = element?.querySelector<HTMLElement>('tc-receipt') ?? null;
          target = receipt ?? element?.querySelector<HTMLElement>('tc-card') ?? null;
          focus = receipt ?? element?.querySelector<HTMLElement>('[tc-card-title]') ?? null;
        }
        const control =
          row === undefined || recommended === undefined ? null : this.answerControlOf(row.item);
        if (row !== undefined && control !== null && recommended !== undefined) {
          const revision = row.item.ownerQuestionsRevision ?? null;
          if (recommended.seenRevision !== null && revision !== recommended.seenRevision) {
            this.mark(target, focus);
            control.showQuestionChanged();
            return;
          }
          const primary = control.canConfirmRecommended()
            ? (element?.querySelector<HTMLElement>('[data-command="approve"]') ?? null)
            : null;
          if (primary !== null) {
            this.mark(target, primary);
            void control.confirmRecommended();
            return;
          }
        }
        this.mark(target, focus);
      },
      { injector: this.injector },
    );
  }

  private mark(target: HTMLElement | null, focus: HTMLElement | null): void {
    if (target !== null && focus !== null) {
      this.ring?.clear();
      this.ring = markArrival(target, focus);
    }
  }

  private async load(project: NeedsYouProjectRef | null): Promise<void> {
    const token = ++this.loadToken;
    this.refreshFailed.set(false);
    try {
      if (project === null) {
        const view = await this.api.needsYou();
        if (token !== this.loadToken) {
          return;
        }
        this.items.set(view.items);
        this.problems.set(view.problems);
        this.setups.set(view.setups);
        this.budgetStops.set(view.budgetStops);
        this.concurrencyStops.set(view.concurrencyStops);
        this.actionsDrifts.set(view.actionsDrifts);
        this.orchestrationWaits.set(view.orchestrationWaits);
        this.stalledJobs.set(view.stalledJobs);
        this.omitted.set(view.omitted);
        this.readOnlySlugs.set(new Set(view.readOnlySlugs));
        this.readSlugs.set(new Set(view.readSlugs));
        this.answeredItems.reconcile(view.readSlugs, this.refsOf(view.items));
      } else {
        const items = await this.api.projectQuestions(project);
        if (token !== this.loadToken) {
          return;
        }
        this.items.set(items);
        this.problems.set([]);
        this.setups.set([]);
        this.budgetStops.set([]);
        this.concurrencyStops.set([]);
        this.actionsDrifts.set([]);
        this.orchestrationWaits.set([]);
        this.stalledJobs.set([]);
        this.omitted.set([]);
        this.readOnlySlugs.set(new Set());
        this.readSlugs.set(new Set([project.slug]));
        this.answeredItems.reconcile([project.slug], this.refsOf(items));
      }
      this.state.set('ready');
      this.loads.update((count) => count + 1);
    } catch {
      // HttpErrorResponse or an unexpected shape alike: the list shows the shared error block, the log has the request.
      if (token !== this.loadToken) {
        return;
      }
      // A failed refresh keeps the cards it showed and says so; with nothing shown yet the error block says why.
      const hasItems = this.items().length > 0;
      this.state.set(hasItems ? 'ready' : 'error');
      this.refreshFailed.set(hasItems);
    }
  }

  private refsOf(items: readonly QuestionItem[]): { slug: string; number: number }[] {
    return items.map((item) => ({ slug: item.project.slug, number: item.number }));
  }
}
