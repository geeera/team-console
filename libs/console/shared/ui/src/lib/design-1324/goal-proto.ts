// Design prototype only (#1324 «До цели», draft PR, not for merge). It renders the UX spec's screen from a GoalDto so
// the owner can judge every state in Storybook; the dev slice rebuilds it as `widgets/goal` + the space section. It is
// not exported from the kit's barrel.
import { ChangeDetectionStrategy, Component, computed, input, signal, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@console/shared/i18n';
import { Button } from '../button/button';
import { Card } from '../card/card';
import { Chip, type ChipTone } from '../chip/chip';
import { Icon, type IconName } from '../icon/icon';
import { Meter } from '../meter/meter';
import { Monitor } from '../monitor/monitor';
import { StateBlock } from '../state-block/state-block';
import { Tab, TabBar } from '../tab-bar/tab-bar';
import { TeamGlyph, type TeamGlyphName } from '../team-glyph/team-glyph';
import { Banner } from '../banner/banner';
import { LiveDot } from '../live-dot/live-dot';
import type {
  GoalBlockerDto,
  GoalDiscrepancyDto,
  GoalDto,
  GoalGroupDto,
  GoalItemDto,
  GoalNextReason,
  GoalSource,
  GoalSourceState,
  OverviewGoalDto,
} from './goal.contract';
import { daysWord, goalCopy, type GoalCopyKey, type GoalLang } from './goal.copy';
import { PROTO_TODAY } from './goal.mock';

export type GoalScreenState = 'ready' | 'loading' | 'error' | 'rate-limited' | 'offline' | 'forbidden';
export type GoalBanner = 'stale' | 'offline' | 'rate-limited' | null;
export type GoalTracker = 'github' | 'console';
export type GoalDevice = 'mac' | 'phone';

const PROJECT = { name: 'shop', slug: 'shop' };
const GROUPS = ['owner', 'external', 'dependency'] as const;
type GroupKey = (typeof GROUPS)[number];
/** First rows shown before «Показать все» (UX spec §5.3). */
const FOLD = 5;

const GROUP_LOOK: Readonly<Record<GroupKey, { glyph: TeamGlyphName | null; icon: IconName | null; hue: string }>> = {
  owner: { glyph: 'you', icon: null, hue: 'intake' },
  external: { glyph: null, icon: 'clock', hue: 'plan' },
  dependency: { glyph: null, icon: 'link', hue: 'check' },
};

const REASON_LOOK: Readonly<Record<GoalNextReason, { tone: ChipTone; icon: IconName }>> = {
  urgent: { tone: 'danger', icon: 'alert' },
  rework: { tone: 'warning', icon: 'refresh' },
  planned: { tone: 'neutral', icon: 'calendar' },
};

const ROLE_GLYPH: Readonly<Record<string, TeamGlyphName>> = {
  dev: 'developers',
  qa: 'qa',
  reviewer: 'review',
  'ui-designer': 'ui-designer',
};

const RULE_ORDER = [
  'design-approved-awaiting',
  'owner-no-question',
  'in-progress-idle',
  'closed-sprint-open',
  'epic-unlinked',
  'blocked-no-reason',
] as const;

/** Only GitHub and same-origin `/p/` links are followed; anything else renders as text (UX spec §6). */
export function safeHref(url: string | null): string | null {
  if (url === null) {
    return null;
  }
  return url.startsWith('https://github.com/') || url.startsWith('/p/') ? url : null;
}

function useLang() {
  const transloco = inject(TranslocoService);
  const lang = toSignal(transloco.langChanges$, { initialValue: transloco.getActiveLang() });
  return computed<GoalLang>(() => (lang() === 'en' ? 'en' : 'ru'));
}

/** One item as a link built from its number: `#412` + an untrusted title as plain text. */
@Component({
  selector: 'tc-goal-item',
  imports: [Icon],
  template: `
    @let it = item();
    @let href = link();
    @if (href !== null) {
      <a
        class="gi"
        [href]="href"
        [attr.target]="external() ? '_blank' : null"
        [attr.rel]="external() ? 'noopener noreferrer' : null"
        (click)="stayInStory($event)"
      >
        <span class="gi__id">{{ it.key ?? '#' + it.number }}</span>
        @if (it.title !== '') {
          <span class="gi__title" dir="auto">{{ it.title }}</span>
        }
        @if (external()) {
          <tc-icon class="gi__ext" name="external" size="sm" />
          <span class="tc-sr-only">{{ opensGitHub() }}</span>
        }
      </a>
    } @else {
      <span class="gi gi--text">
        <span class="gi__id">{{ it.key ?? '#' + it.number }}</span>
        <span class="gi__title" dir="auto">{{ it.title }}</span>
      </span>
    }
  `,
  styleUrl: './goal-proto.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'gi-host' },
})
export class GoalItemProto {
  readonly item = input.required<GoalItemDto>();
  readonly lang = input<GoalLang>('ru');

  protected readonly link = computed(() =>
    safeHref(this.item().url ?? `/p/${PROJECT.slug}/t/${this.item().number}`),
  );
  protected readonly external = computed(() => this.link()?.startsWith('https://') === true);
  protected readonly opensGitHub = computed(() => goalCopy(this.lang(), 'board.opensGitHub'));

  /** In-app paths would navigate the Storybook frame away. */
  protected stayInStory(event: MouseEvent): void {
    if (!this.external()) {
      event.preventDefault();
    }
  }
}

@Component({
  selector: 'tc-goal-proto',
  imports: [Banner, Button, Card, Chip, GoalItemProto, Icon, LiveDot, Meter, Monitor, StateBlock, TeamGlyph],
  templateUrl: './goal-proto.html',
  styleUrl: './goal-proto.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'g' },
})
export class GoalScreenProto {
  readonly data = input<GoalDto | null>(null);
  readonly state = input<GoalScreenState>('ready');
  readonly banner = input<GoalBanner>(null);
  readonly tracker = input<GoalTracker>('github');
  readonly refreshing = input(false);

  protected readonly lang = useLang();
  protected readonly groups = GROUPS;
  protected readonly groupLook = GROUP_LOOK;
  protected readonly reasonLook = REASON_LOOK;
  protected readonly fold = FOLD;
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly pressedRefresh = signal(false);

  protected t(key: GoalCopyKey, params: Readonly<Record<string, string | number>> = {}): string {
    return goalCopy(this.lang(), key, params);
  }

  protected time(iso: string): string {
    return new Intl.DateTimeFormat(this.lang(), { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  }

  protected num(n: number): string {
    return new Intl.NumberFormat(this.lang()).format(n);
  }

  protected source(name: GoalSource): GoalSourceState {
    return this.data()?.sources[name] ?? 'failed';
  }

  /** A count as the spec's rule wants it: the number, «не меньше N», or «не прочитано» with no number. */
  protected count(n: number, state: GoalSourceState): string {
    if (state === 'failed') {
      return this.t('goal.count.unread');
    }
    return state === 'truncated' ? this.t('goal.count.atLeast', { n: this.num(n) }) : this.num(n);
  }

  protected readonly isPartial = computed(() => {
    const d = this.data();
    return d !== null && Object.values(d.sources).some((s) => s !== 'ok');
  });

  protected readonly stamp = computed(() => {
    const d = this.data();
    if (d === null) {
      return '';
    }
    return this.t(this.isPartial() ? 'goal.updatedPartial' : 'goal.updatedAt', { time: this.time(d.readAt) });
  });

  /** The way state the open-items read leaves: the three groups never claim a total from a partial read. */
  protected readonly wayState = computed<GoalSourceState>(() => {
    const d = this.data();
    if (d === null) {
      return 'failed';
    }
    const open = d.sources.openItems;
    if (open !== 'ok') {
      return open;
    }
    return GROUPS.every((g) => d.inTheWay[g].complete) ? 'ok' : 'truncated';
  });

  protected readonly inTheWay = computed(() => {
    const d = this.data();
    return d === null ? 0 : GROUPS.reduce((sum, g) => sum + d.inTheWay[g].count, 0);
  });

  protected readonly nothingInTheWay = computed(() => this.wayState() === 'ok' && this.inTheWay() === 0);

  protected readonly mismatchState = computed<GoalSourceState>(() => {
    const d = this.data();
    if (d === null) {
      return 'failed';
    }
    if (d.discrepancies.complete) {
      return 'ok';
    }
    return d.discrepancies.total === 0 ? 'failed' : 'truncated';
  });

  protected groupState(key: GroupKey): GoalSourceState {
    const d = this.data();
    if (d === null) {
      return 'failed';
    }
    const open = d.sources.openItems;
    if (open !== 'ok') {
      return open;
    }
    return d.inTheWay[key].complete ? 'ok' : 'truncated';
  }

  protected group(key: GroupKey): GoalGroupDto {
    return (this.data() as GoalDto).inTheWay[key];
  }

  protected groupTitle(key: GroupKey): GoalCopyKey {
    return `goal.way.${key === 'owner' ? 'owner' : key === 'external' ? 'external' : 'dependency'}`;
  }

  protected isBlockerItem(blocker: GoalBlockerDto | undefined): blocker is GoalItemDto {
    return blocker !== undefined && blocker !== 'unread';
  }

  protected isOpen(key: string): boolean {
    return this.expanded().has(key);
  }

  protected toggle(key: string): void {
    this.expanded.update((open) => {
      const next = new Set(open);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  protected shown<T>(key: string, items: readonly T[]): readonly T[] {
    return this.isOpen(key) ? items : items.slice(0, FOLD);
  }

  protected readonly demo = computed(() => {
    const due = this.data()?.sprint?.dueOn ?? null;
    if (due === null) {
      return null;
    }
    const date = new Intl.DateTimeFormat(this.lang(), { day: 'numeric', month: 'short' }).format(
      new Date(`${due}T12:00:00`),
    );
    const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${PROTO_TODAY}T00:00:00Z`)) / 86_400_000);
    if (days < 0) {
      return this.t('board.demo', { date });
    }
    if (days === 0) {
      return this.t('board.demoToday', { date });
    }
    return this.t('board.demoIn', { date, n: days, days: daysWord(this.lang(), days) });
  });

  protected readonly epicsSorted = computed(() => this.data()?.epics.items ?? []);

  protected readonly mismatches = computed<readonly GoalDiscrepancyDto[]>(() =>
    [...(this.data()?.discrepancies.items ?? [])].sort(
      (a, b) => RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule),
    ),
  );

  protected ruleText(rule: string): string {
    return (RULE_ORDER as readonly string[]).includes(rule)
      ? this.t(`goal.mismatch.rule.${rule}` as GoalCopyKey)
      : this.t('goal.mismatch.rule.other');
  }

  protected roleName(role: string): string {
    const key = `role.${role}` as GoalCopyKey;
    return role in ROLE_GLYPH ? this.t(key) : role;
  }

  protected roleGlyph(role: string): TeamGlyphName | null {
    return ROLE_GLYPH[role] ?? null;
  }

  protected kindName(kind: string): string {
    const key = `jobs.kind.${kind}` as GoalCopyKey;
    return ['task', 'review', 'slot-qa', 'design-revision'].includes(kind) ? this.t(key) : kind;
  }

  protected jobItem(n: number): GoalItemDto {
    return this.tracker() === 'github'
      ? { number: n, key: null, title: '', url: `https://github.com/acme/shop/issues/${n}` }
      : { number: n, key: `TC-${n}`, title: '', url: null };
  }

  protected sprintItem(sprint: NonNullable<GoalDiscrepancyDto['sprint']>): GoalItemDto {
    return { number: sprint.number, key: this.t('goal.mismatch.sprint', { n: sprint.number }), title: '', url: sprint.url };
  }

  protected refresh(): void {
    this.pressedRefresh.set(true);
  }

  protected jump(event: MouseEvent, id: string): void {
    event.preventDefault();
    const target = document.getElementById(id);
    target?.focus();
  }
}

/** The project space around the screen: the Mac tab row or the phone's five-item bottom bar. */
@Component({
  selector: 'tc-goal-shell',
  imports: [Icon, Tab, TabBar],
  template: `
    <header class="gs__head">
      <h1 class="gs__name">{{ project }}</h1>
      @if (device() === 'mac') {
        <nav tc-tab-bar class="gs__tabs" [attr.aria-label]="t('space.sections')">
          @for (tab of tabs; track tab.key) {
            <a tc-tab href="#" [current]="tab.key === 'goal'" (click)="$event.preventDefault()">
              <tc-icon [name]="tab.icon" />{{ t(tab.label) }}
            </a>
          }
        </nav>
      }
    </header>
    <main class="gs__body tc-page-grid">
      <ng-content />
    </main>
    @if (device() === 'phone') {
      <nav tc-tab-bar bottom [attr.aria-label]="t('space.sections')">
        @for (tab of tabs; track tab.key) {
          <a tc-tab href="#" [current]="tab.key === 'goal'" (click)="$event.preventDefault()">
            <tc-icon [name]="tab.icon" size="lg" />{{ t(tab.label) }}
          </a>
        }
      </nav>
    }
  `,
  styleUrl: './goal-proto.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'gs', '[class.gs--phone]': 'device() === "phone"' },
})
export class GoalShellProto {
  readonly device = input<GoalDevice>('mac');
  protected readonly lang = useLang();
  protected readonly project = PROJECT.name;
  protected readonly tabs: readonly { key: string; label: GoalCopyKey; icon: IconName }[] = [
    { key: 'questions', label: 'space.questions', icon: 'inbox' },
    { key: 'board', label: 'space.board', icon: 'board' },
    { key: 'goal', label: 'space.goal', icon: 'flag' },
    { key: 'artifacts', label: 'space.artifacts', icon: 'stack' },
    { key: 'demo', label: 'space.demo', icon: 'play' },
  ];

  protected t(key: GoalCopyKey): string {
    return goalCopy(this.lang(), key);
  }
}

/** The overview card with its goal line: its own link under the card's board link, outside it (UX spec §2.2). */
@Component({
  selector: 'tc-goal-overview-proto',
  imports: [Button, Chip, Icon, Meter],
  template: `
    <ul class="ovg">
      @for (variant of variants(); track $index) {
        <li class="ovg__card">
          <a class="ovg__main" href="#" (click)="$event.preventDefault()">
            <span class="ovg__top">
              <span class="ovg__name">{{ variant.name }}</span>
              <tc-chip dot tone="success">{{ t('overview.team.running') }}</tc-chip>
            </span>
            <span class="ovg__line">
              <span dir="auto">Sprint 07 — Онбординг</span> · {{ t('overview.demo', { date: demoDate() }) }}
            </span>
            <span class="ovg__countdown">{{ t('overview.countdown', { n: 8, days: days() }) }}</span>
            <tc-meter appear [value]="12" [max]="20" />
            <span class="ovg__foot">
              <span>{{ t('overview.done', { done: 12, total: 20 }) }}</span>
              <tc-chip tone="accent">{{ t('overview.waiting', { n: 2 }) }}</tc-chip>
            </span>
          </a>
          <a
            class="ovg__goal"
            [class.ovg__goal--clear]="isClear(variant.goal)"
            [class.ovg__goal--busy]="isBusy(variant.goal)"
            href="#"
            [attr.aria-label]="t('goal.overview.aria', { name: variant.name, line: line(variant.goal) })"
            (click)="$event.preventDefault()"
          >
            <tc-icon class="ovg__flag" name="flag" size="sm" />
            <span class="ovg__goal-text">{{ line(variant.goal) }}</span>
            <tc-icon class="ovg__chevron" name="chevron-right" size="sm" />
          </a>
          <div class="ovg__actions">
            <button tc-button size="sm" variant="quiet" type="button">{{ t('overview.commands') }}</button>
          </div>
        </li>
      }
    </ul>
  `,
  styleUrl: './goal-proto.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GoalOverviewProto {
  readonly variants = input.required<readonly { readonly name: string; readonly goal: OverviewGoalDto }[]>();
  protected readonly lang = useLang();

  protected t(key: GoalCopyKey, params: Readonly<Record<string, string | number>> = {}): string {
    return goalCopy(this.lang(), key, params);
  }

  protected readonly demoDate = computed(() =>
    new Intl.DateTimeFormat(this.lang(), { day: 'numeric', month: 'short' }).format(new Date('2026-12-18T12:00:00')),
  );
  protected readonly days = computed(() => daysWord(this.lang(), 8));

  protected line(goal: OverviewGoalDto): string {
    if (goal === null) {
      return this.t('goal.overview.plain');
    }
    if (goal.inTheWay > 0) {
      return this.t(goal.complete ? 'goal.overview.line' : 'goal.overview.lineAtLeast', { n: goal.inTheWay });
    }
    return this.t(goal.complete ? 'goal.overview.clear' : 'goal.overview.unread');
  }

  protected isClear(goal: OverviewGoalDto): boolean {
    return goal !== null && goal.inTheWay === 0 && goal.complete;
  }

  protected isBusy(goal: OverviewGoalDto): boolean {
    return goal !== null && goal.inTheWay > 0;
  }
}
