import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { JobsStore, LIMITS_PAGE_ROUTE, limitWaitSummaryOf } from '@console/entities/job';
import {
  nowLineOf,
  orchestrationFailureKeyOf,
  OrchestrationRunStore,
  pauseReasonKeyOf,
  runPhaseOf,
  startingOfflineKeyOf,
  type RunPhase,
} from '@console/entities/orchestration';
import { projectQuestionsRouteOf } from '@console/entities/project';
import { costTextOf, ProjectCostApi } from '@console/entities/analytics';
import { ScheduleLine } from '@console/entities/schedule';
import type { TeamGraphPhase, TeamGraphRunState } from '@console/entities/team-graph';
import { TeamStatusStore } from '@console/entities/team-run';
import { OrchestrationControls, OrchestrationWait, WAIT_KEYS } from '@console/features/orchestration';
import { ProjectStops } from '@console/features/stop-account';
import { NetworkStatus } from '@console/shared/api';
import { PersistedStateStore, type TeamView } from '@console/shared/persisted-state';
import {
  LocalDayPipe,
  LocalTimePipe,
  TranslocoPipe,
  TranslocoPluralPipe,
  TranslocoService,
} from '@console/shared/i18n';
import { LocalDurationPipe } from './duration';
import {
  Banner,
  Button,
  Callout,
  Icon,
  LiveDot,
  Meter,
  Segment,
  SegmentedRadio,
  StateBlock,
} from '@console/shared/ui';
import {
  ORCHESTRATE_MAX_STEPS,
  type JobEventDto,
  type OrchestrationRunStepDto,
  type ProjectCostDto,
} from '@shared/contracts';
import { RunHistoryList } from './run-history';
import { RunLastCard } from './run-last-card';
import { RunStep } from './run-step';

/**
 * The team run (#1036, UX spec on the issue): where the run stands, what needs the owner, the task tally, the steps
 * newest first with their children, and how the last run ended. Reads `GET …/orchestration/run` through its own store
 * (polled while visible) and the project's jobs for the runner availability, who may act, and the events of the jobs
 * running now. A failed refresh keeps the story on screen (S10). Start and Stop are the #1042 controls, owner only.
 * One polite live region announces transitions of the run, never a refresh or the event tail.
 */
@Component({
  selector: 'tc-run-view',
  imports: [
    Banner,
    Button,
    Callout,
    Icon,
    LiveDot,
    LocalDayPipe,
    LocalDurationPipe,
    LocalTimePipe,
    Meter,
    OrchestrationControls,
    OrchestrationWait,
    RouterLink,
    RunHistoryList,
    RunLastCard,
    RunStep,
    ScheduleLine,
    Segment,
    SegmentedRadio,
    StateBlock,
    TranslocoPipe,
    TranslocoPluralPipe,
  ],
  providers: [OrchestrationRunStore, JobsStore],
  templateUrl: './run-view.html',
  styleUrl: './run-view.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'run-view', '[attr.data-phase]': 'phase()', '[attr.data-view]': 'view()' },
})
export class RunView {
  protected readonly store = inject(OrchestrationRunStore);
  protected readonly jobs = inject(JobsStore);
  protected readonly stops = inject(ProjectStops);
  private readonly teamStatus = inject(TeamStatusStore);
  private readonly network = inject(NetworkStatus);
  private readonly transloco = inject(TranslocoService);
  private readonly persisted = inject(PersistedStateStore);
  private readonly costApi = inject(ProjectCostApi);

  readonly slug = input.required<string>();
  readonly projectName = input('');
  /** `owner/name`: the only repository a PR link is built for. */
  readonly repo = input<string | null>(null);

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  protected readonly max = ORCHESTRATE_MAX_STEPS;
  protected readonly run = this.store.run;
  /** The moment of the last read: elapsed times, leases and the stalled rule are judged against it, not a ticking clock. */
  protected readonly nowMs = computed(() => this.store.readAt()?.getTime() ?? 0);
  protected readonly phase = computed((): RunPhase | null => {
    const run = this.run();
    return run === null ? null : runPhaseOf(run, this.nowMs());
  });
  protected readonly nowLine = computed(() => {
    const run = this.run();
    const phase = this.phase();
    // Stopped work has its own line: "step 3 is running" beside it would be untrue.
    const hasOwnLine = phase === 'waiting' || this.offReason() !== null;
    return run === null || phase === null || hasOwnLine ? null : nowLineOf(run, phase, this.max);
  });
  /** #1326 UX §6.2.2: how many children wait for a limit reset, for the summary's second line. */
  protected readonly limitWait = computed(() => {
    const run = this.run();
    return run === null
      ? null
      : limitWaitSummaryOf(
          run.steps.flatMap((step) => [step.job, ...step.children.map((child) => child.job)]),
        );
  });
  protected readonly limitWaitKey = computed(() => {
    const until = this.limitWait()?.until ?? null;
    if (until === null) {
      return 'run.heldLineUnknown';
    }
    return new Date(until).toDateString() === new Date(this.nowMs()).toDateString()
      ? 'run.heldLine'
      : 'run.heldLineDay';
  });
  protected readonly limitsLink = LIMITS_PAGE_ROUTE;
  /** #1326 UX §9: the run's cost, read for the account owner alone (ADR 0013); a failed read leaves the line out. */
  protected readonly runCost = signal<ProjectCostDto | null>(null);
  protected readonly runCostText = computed(() => {
    const cost = this.runCost();
    if (cost === null || cost.jobs === 0) {
      return null;
    }
    const usd = costTextOf(cost, this.transloco.getActiveLang(), (key, params) =>
      this.transloco.translate(key, params),
    );
    return { usd, isApiEstimate: cost.pricing === 'api-estimate' };
  });
  protected readonly startingOfflineKey = computed(() => {
    const phase = this.phase();
    // While work is stopped the first step waits for the resume, whatever the computer does.
    return phase === null || this.offReason() !== null
      ? null
      : startingOfflineKeyOf(phase, this.jobs.availability());
  });
  /** «Схема · Шаги» (#1155): the graph is projected by the page that hosts this view; «Шаги» is the #1036 story. */
  readonly view = this.persisted.teamView;
  readonly canManage = computed(() => this.jobs.canRunNow());
  protected readonly isMember = computed(() => this.jobs.status() === 'ready' && !this.jobs.canRunNow());
  protected readonly isActive = computed(() => {
    const phase = this.phase();
    return phase !== null && phase !== 'never' && phase !== 'ended';
  });
  protected readonly isHeadline = computed(() => this.phase() !== 'never' && this.phase() !== 'ended');
  protected readonly waitReason = computed(() => this.run()?.orchestration.waitReason ?? null);
  protected readonly waitKey = computed(() => {
    const reason = this.waitReason();
    return reason === null ? null : WAIT_KEYS[reason];
  });
  protected readonly waitInput = computed(() => {
    const reason = this.waitReason();
    const run = this.run();
    return reason === null || run === null
      ? null
      : {
          project: { slug: this.slug(), name: this.projectName() || this.slug() },
          reason,
          steps: run.orchestration.steps,
        };
  });
  protected readonly questionsLink = computed(() => projectQuestionsRouteOf(this.slug()));

  /** #1559: the account's work is stopped: nothing starts, and a run under way waits for the resume. */
  protected readonly offReason = computed(() => this.stops.offReasonOf(this.slug()));
  protected readonly pauseReasonKey = computed(() => {
    if (!this.isActive() || this.teamStatus.slug() !== this.slug()) {
      return null;
    }
    return pauseReasonKeyOf(this.teamStatus.status()?.state ?? null);
  });

  protected readonly tally = computed(() => {
    const children = this.run()?.orchestration.children;
    if (children === undefined || !this.isActive()) {
      return null;
    }
    const total = children.queued + children.running + children.finished + children.failed;
    return total === 0 ? null : { ...children, total };
  });

  /** S10: the story is older than the last attempt to read it. */
  readonly staleKey = computed(() => {
    if (this.store.status() !== 'ready') {
      return null;
    }
    // Offline is said at once, not only after the next read fails (UX spec S10).
    if (!this.network.online()) {
      return 'run.staleOffline';
    }
    return this.store.failure() === null ? null : 'run.stale';
  });

  readonly startedAt = computed(() => (this.isActive() ? (this.run()?.startedAt ?? null) : null));
  /** The start of a run that goes on now: "running for 5 min" is untrue of one that waits for the resume. */
  readonly runningSince = computed(() => (this.offReason() === null ? this.startedAt() : null));
  protected readonly elapsedMs = computed(() => {
    const started = this.runningSince();
    const since = started === null ? Number.NaN : Date.parse(started);
    return Number.isFinite(since) ? Math.max(0, this.nowMs() - since) : null;
  });

  /** Whether the run could be read at all; the page shows the graph unless it could not. */
  readonly status = this.store.status;

  /** The run as the team graph needs it (#1155); `null` until the story is read. */
  readonly graphRun = computed((): TeamGraphRunState | null => {
    const run = this.run();
    const phase = this.phase();
    if (run === null || phase === null) {
      return null;
    }
    return {
      phase: this.graphPhaseOf(phase),
      step: run.orchestration.steps,
      maxSteps: this.max,
      waitsForOwner: phase === 'waiting' && this.waitReason() === 'owner',
    };
  });

  /** Which steps the owner opened or closed; the newest is open until they say otherwise. */
  private readonly toggledSteps = signal<ReadonlyMap<string, boolean>>(new Map());

  /** The transition said once to a screen reader: the Now line's words, updated only when the phase changes. */
  protected readonly announcement = signal('');
  private lastPhase: RunPhase | null = null;

  constructor() {
    // The run's cost follows the run (#1326 §9): re-read when the story moves, never for a member.
    effect((onCleanup) => {
      const runId = this.run()?.orchestration.runId ?? null;
      const movedAt = this.run()?.updatedAt ?? null;
      const slug = this.slug();
      if (runId === null || !this.canManage()) {
        this.runCost.set(null);
        return;
      }
      let isCurrent = true;
      onCleanup(() => {
        isCurrent = false;
      });
      void movedAt;
      void this.readRunCost(slug, runId, () => isCurrent);
    });
    effect((onCleanup) => {
      const slug = this.slug();
      untracked(() => {
        this.toggledSteps.set(new Map());
        this.seenNewest.set(new Set());
        this.lastPhase = null;
        const stopRun = this.store.watch(slug);
        const stopJobs = this.jobs.watch(slug);
        onCleanup(() => {
          stopRun();
          stopJobs();
        });
      });
    });
    // A stop cancels the step under way and a resume starts the next one: read the run then, not at the next poll.
    let readFor: { readonly slug: string; readonly isStopped: boolean } | null = null;
    effect(() => {
      const now = { slug: this.slug(), isStopped: this.offReason() !== null };
      const isNews = readFor?.slug === now.slug && readFor.isStopped !== now.isStopped;
      readFor = now;
      if (isNews) {
        untracked(() => void this.refresh());
      }
    });
    effect(() => {
      const newest = this.run()?.steps[0]?.job.id;
      if (newest !== undefined && !untracked(this.seenNewest).has(newest)) {
        this.seenNewest.update((seen) => new Set([...seen, newest]));
      }
    });
    effect(() => {
      const phase = this.phase();
      const run = this.run();
      if (phase === null || run === null || phase === this.lastPhase) {
        return;
      }
      const isFirst = this.lastPhase === null;
      this.lastPhase = phase;
      // The first reading is what the page shows on arrival: only a change is news.
      if (!isFirst) {
        untracked(() => this.announcement.set(this.announcementOf(phase)));
      }
    });
  }

  /** On the phone the heading takes focus on arrival (UX spec #1036 §6). */
  focusHeading(): void {
    this.heading().nativeElement.focus();
  }

  protected isOpen(step: OrchestrationRunStepDto, index: number): boolean {
    return this.toggledSteps().get(step.job.id) ?? (index === 0 || this.seenNewest().has(step.job.id));
  }

  /** Every step that was once the newest: it stays open when a newer one arrives, so the owner's place is kept. */
  private readonly seenNewest = signal<ReadonlySet<string>>(new Set());

  protected toggle(step: OrchestrationRunStepDto, index: number): void {
    const next = new Map(this.toggledSteps());
    next.set(step.job.id, !this.isOpen(step, index));
    this.toggledSteps.set(next);
  }

  protected setView(view: TeamView): void {
    this.persisted.setTeamView(view);
  }

  protected readonly eventsOf = (jobId: string): readonly JobEventDto[] => this.jobs.eventsOf(jobId);

  protected failureKey(): string {
    return orchestrationFailureKeyOf(this.store.failure() ?? { kind: 'error', slug: null });
  }

  private async readRunCost(slug: string, runId: string, isCurrent: () => boolean): Promise<void> {
    const read = await this.costApi.get(slug, { kind: 'run', run: runId });
    if (isCurrent()) {
      this.runCost.set(read.ok ? read.value : null);
    }
  }

  protected async refresh(): Promise<void> {
    await Promise.all([this.store.refresh(), this.jobs.refresh()]);
  }

  /** Start or Stop changed the run: read the story now, not at the next poll. */
  protected onChanged(): void {
    void this.refresh();
  }

  /** Only a run that moves animates the graph: a paused, stalled or stale one holds still with its counts. */
  private graphPhaseOf(phase: RunPhase): TeamGraphPhase {
    if (phase === 'never' || phase === 'ended' || phase === 'waiting') {
      return phase;
    }
    if (this.staleKey() !== null) {
      return 'stale';
    }
    return this.offReason() !== null || this.pauseReasonKey() !== null || phase === 'stalled'
      ? 'paused'
      : 'running';
  }

  private announcementOf(phase: RunPhase): string {
    const run = this.run();
    if (this.offReason() !== null) {
      // The run's own steps are no news then; the shell's banner tells of the stop.
      return phase === 'ended' ? this.transloco.translate('run.last.title') : '';
    }
    if (phase === 'waiting' || phase === 'stalled') {
      // Their block is an alert of its own: said once there, never twice.
      return '';
    }
    if (phase === 'ended') {
      return this.transloco.translate('run.last.title');
    }
    const line = run === null ? null : nowLineOf(run, phase, this.max);
    return line === null ? '' : this.transloco.translate(line.key, line.params);
  }
}
