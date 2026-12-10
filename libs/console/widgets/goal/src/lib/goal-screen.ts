import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import {
  areBlockersPartial,
  GOAL_GROUPS,
  goalCountTextOf,
  groupCountOf,
  groupStateOf,
  inTheWayCountOf,
  isKnownRule,
  isNamedBlocker,
  isNothingInTheWay,
  isPartlyRead,
  jobItemOf,
  mismatchCountOf,
  sortedDiscrepancies,
  sprintStateOf,
  type GoalCount,
  type GoalGroupKey,
  type GoalReadFailure,
  type GoalStatus,
} from '@console/entities/goal';
import { JOB_STATE_ICONS } from '@console/entities/job';
import { PermissionSettingsLink, ProjectSetupLink } from '@console/entities/project';
import { daysUntilDemo, demoDayOf } from '@console/entities/sprint';
import { glyphOfRole } from '@console/entities/team-graph';
import {
  localDayOf,
  localNumberOf,
  localTimeOf,
  pluralKeyOf,
  TranslocoPipe,
  TranslocoService,
} from '@console/shared/i18n';
import {
  Banner,
  Button,
  Card,
  Chip,
  Icon,
  LiveDot,
  Meter,
  Monitor,
  StateBlock,
  TeamGlyph,
  type ChipTone,
  type IconName,
  type TeamGlyphName,
} from '@console/shared/ui';
import {
  GOAL_BLOCKER_READS,
  isJobKind,
  isTeamRole,
  type GoalDiscrepancyDto,
  type GoalDto,
  type GoalGroupDto,
  type GoalItemDto,
  type GoalJobDto,
  type GoalNextReason,
  type GoalSourceState,
} from '@shared/contracts';
import { GoalItem } from './goal-item';

/** The project the screen belongs to: links are built in it, and the cache note is for GitHub Issues only. */
export interface GoalScreenProject {
  readonly slug: string;
  /** `owner/name`. */
  readonly repo: string;
  /** The console tracker's key prefix; `null` on GitHub Issues. */
  readonly keyPrefix: string | null;
}

export type GoalScreenState =
  | 'loading'
  | 'ready'
  | 'offline'
  | 'rate-limited'
  | 'forbidden'
  | 'not-installed'
  | 'permission-not-accepted'
  | 'error';

export type GoalBanner = 'stale' | 'offline' | 'rate-limited' | null;

/** Rows shown before «Показать все» (§5.3). */
export const GOAL_FOLD = 5;

/** The block ids the jump links move focus to. */
export const GOAL_WAY_ID = 'goal-way';
export const GOAL_MISMATCH_ID = 'goal-mismatch';

interface GroupLook {
  readonly glyph: TeamGlyphName | null;
  readonly icon: IconName | null;
  readonly hue: string;
}

const GROUP_LOOK: Readonly<Record<GoalGroupKey, GroupLook>> = {
  owner: { glyph: 'you', icon: null, hue: 'intake' },
  external: { glyph: null, icon: 'clock', hue: 'plan' },
  dependency: { glyph: null, icon: 'link', hue: 'check' },
};

const REASON_LOOK: Readonly<Record<GoalNextReason, { readonly tone: ChipTone; readonly icon: IconName }>> = {
  urgent: { tone: 'danger', icon: 'alert' },
  rework: { tone: 'warning', icon: 'refresh' },
  planned: { tone: 'neutral', icon: 'calendar' },
};

interface GroupView {
  readonly key: GoalGroupKey;
  readonly look: GroupLook;
  readonly group: GoalGroupDto;
  readonly state: GoalSourceState;
  readonly count: GoalCount;
}

/**
 * «До цели» (#1324, UX spec §4–§9) from one `GoalDto`: the sprint on the ink monitor, the epics, «Что мешает» in its
 * three groups, «Сейчас», «Дальше» and «Расхождения», plus the whole-screen states. Presentational: the read, the poll
 * and the announcement are the caller's (`GoalView`). Every count follows §5.1 — a partly read source says «не меньше
 * N» with «прочитано не всё», a failed one shows no number — so the screen never presents a lower number as a total.
 * Titles are untrusted: interpolated only.
 */
@Component({
  selector: 'tc-goal-screen',
  imports: [
    Banner,
    Button,
    Card,
    Chip,
    GoalItem,
    Icon,
    LiveDot,
    Meter,
    Monitor,
    PermissionSettingsLink,
    ProjectSetupLink,
    RouterLink,
    StateBlock,
    TeamGlyph,
    TranslocoPipe,
  ],
  templateUrl: './goal-screen.html',
  styleUrl: './goal-screen.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'g', 'data-testid': 'goal' },
})
export class GoalScreen {
  private readonly transloco = inject(TranslocoService);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  readonly project = input.required<GoalScreenProject>();
  readonly goal = input<GoalDto | null>(null);
  readonly status = input<GoalStatus>('loading');
  readonly failure = input<GoalReadFailure | null>(null);
  /** When a rate-limited read runs again (`Date.now()`). */
  readonly retryAt = input<number | null>(null);
  readonly isOnline = input(true);
  /** Обновить's read is under way. */
  readonly refreshing = input(false);
  /** What the polite region says once: the result of an Обновить the person pressed. */
  readonly announcement = input('');
  /** The page's clock, for the demo countdown. */
  readonly now = input(Date.now());

  readonly refresh = output();
  readonly retry = output();

  protected readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  protected readonly fold = GOAL_FOLD;
  protected readonly wayId = GOAL_WAY_ID;
  protected readonly mismatchId = GOAL_MISMATCH_ID;
  protected readonly reasonLook = REASON_LOOK;
  protected readonly jobStateIcons = JOB_STATE_ICONS;
  protected readonly blockerReads = GOAL_BLOCKER_READS;
  private readonly expanded = signal<ReadonlySet<string>>(new Set());

  protected readonly isConsoleTracker = computed(() => this.project().keyPrefix !== null);

  protected readonly state = computed<GoalScreenState>(() => {
    if (this.goal() !== null) {
      return 'ready';
    }
    const failed = this.failure();
    if (failed === null || this.status() === 'loading' || this.status() === 'idle') {
      return 'loading';
    }
    if (failed.failure === 'offline' || !this.isOnline()) {
      return 'offline';
    }
    return failed.failure === 'error' ? 'error' : failed.failure;
  });

  protected readonly banner = computed<GoalBanner>(() => {
    if (this.goal() === null) {
      return null;
    }
    const failed = this.failure();
    if (!this.isOnline() || failed?.failure === 'offline') {
      return 'offline';
    }
    if (failed === null) {
      return null;
    }
    return failed.failure === 'rate-limited' && this.retryAt() !== null ? 'rate-limited' : 'stale';
  });

  protected readonly stamp = computed(() => {
    const goal = this.goal();
    if (goal === null) {
      return '';
    }
    const key = isPartlyRead(goal) ? 'goal.updatedPartial' : 'goal.updatedAt';
    return this.t(key, { time: localTimeOf(goal.readAt, this.lang()) });
  });

  protected readonly readTime = computed(() => {
    const goal = this.goal();
    return goal === null ? '' : localTimeOf(goal.readAt, this.lang());
  });

  protected readonly retryTime = computed(() => {
    const retryAt = this.retryAt();
    return retryAt === null ? '' : localTimeOf(retryAt, this.lang());
  });

  protected readonly sprintState = computed(() => {
    const goal = this.goal();
    return goal === null ? 'none' : sprintStateOf(goal);
  });

  /** The board's demo line, same keys and same days (`board.demoIn.*`). */
  protected readonly demo = computed(() => {
    const dueOn = this.goal()?.sprint?.dueOn ?? null;
    if (dueOn === null) {
      return null;
    }
    const lang = this.lang();
    const date = localDayOf(demoDayOf(dueOn), lang);
    const days = daysUntilDemo(dueOn, new Date(this.now()));
    if (days === 0) {
      return this.t('board.demoToday', { date });
    }
    if (days > 0) {
      return this.t(pluralKeyOf('board.demoIn', lang, days), { date, n: days });
    }
    return this.t('board.demo', { date });
  });

  protected readonly groups = computed<readonly GroupView[]>(() => {
    const goal = this.goal();
    if (goal === null) {
      return [];
    }
    return GOAL_GROUPS.map((key) => ({
      key,
      look: GROUP_LOOK[key],
      group: goal.inTheWay[key],
      state: groupStateOf(goal, key),
      count: groupCountOf(goal, key),
    }));
  });

  protected readonly inTheWay = computed(() => {
    const goal = this.goal();
    return goal === null ? ({ kind: 'unread' } as const) : inTheWayCountOf(goal);
  });
  protected readonly isNothingInTheWay = computed(() => {
    const goal = this.goal();
    return goal !== null && isNothingInTheWay(goal);
  });
  protected readonly areBlockersPartial = computed(() => {
    const goal = this.goal();
    return goal !== null && areBlockersPartial(goal);
  });
  protected readonly mismatchCount = computed(() => {
    const goal = this.goal();
    return goal === null ? ({ kind: 'unread' } as const) : mismatchCountOf(goal);
  });
  protected readonly mismatches = computed(() => sortedDiscrepancies(this.goal()?.discrepancies.items ?? []));

  focusHeading(): void {
    this.heading()?.nativeElement.focus();
  }

  headingElement(): ElementRef<HTMLElement> | undefined {
    return this.heading();
  }

  protected t(key: string, params: Readonly<Record<string, unknown>> = {}): string {
    this.lang();
    return this.transloco.translate(key, params);
  }

  protected localTime(iso: string): string {
    return localTimeOf(iso, this.lang());
  }

  protected num(n: number): string {
    return localNumberOf(n, this.lang());
  }

  /** A count in words (§5.1): the number, «не меньше N», or «не прочитано». */
  protected countText(count: GoalCount): string {
    return goalCountTextOf(count, (key, params) => this.t(key, params), this.lang());
  }

  protected isOpen(key: string): boolean {
    return this.expanded().has(key);
  }

  protected toggle(key: string): void {
    this.expanded.update((open) => {
      const next = new Set(open);
      if (!next.delete(key)) {
        next.add(key);
      }
      return next;
    });
  }

  protected shown<T>(key: string, items: readonly T[]): readonly T[] {
    return this.isOpen(key) ? items : items.slice(0, GOAL_FOLD);
  }

  /** In-page links move focus to the block's heading, instantly (no smooth scroll under any motion setting). */
  protected jump(event: Event, id: string): void {
    event.preventDefault();
    const target = (event.currentTarget as HTMLElement | null)?.ownerDocument.getElementById(id) ?? null;
    target?.focus();
  }

  protected isNamedBlocker = isNamedBlocker;

  protected ruleText(rule: string): string {
    return this.t(isKnownRule(rule) ? `goal.mismatch.rule.${rule}` : 'goal.mismatch.rule.other');
  }

  protected sprintItem(sprint: NonNullable<GoalDiscrepancyDto['sprint']>): GoalItemDto {
    return { number: sprint.number, key: null, title: '', url: sprint.url };
  }

  protected jobItem(number: number): GoalItemDto {
    return jobItemOf(number, this.project());
  }

  /** An unknown role or kind shows its id as plain text (§5.3). */
  protected roleName(job: GoalJobDto): string {
    return isTeamRole(job.role) ? this.t(`teamConfig.role.name.${job.role}`) : job.role;
  }

  protected roleGlyph(job: GoalJobDto): TeamGlyphName | null {
    return isTeamRole(job.role) ? glyphOfRole(job.role) : null;
  }

  protected kindName(job: GoalJobDto): string {
    return isJobKind(job.kind) ? this.t(`jobs.kind.${job.kind}`) : job.kind;
  }
}
