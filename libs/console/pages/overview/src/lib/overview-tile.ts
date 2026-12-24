import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { overviewGoalLineOf } from '@console/entities/goal';
import {
  overviewTeamOf,
  projectHueOf,
  spaceUrlOf,
  TEAM_SHOWN_TONES,
  type OverviewProject,
} from '@console/entities/project';
import { daysUntilDemo, demoDayOf } from '@console/entities/sprint';
import { snoozeWhenOf } from '@console/features/snooze';
import {
  localDayOf,
  localNumberOf,
  LocalNumberPipe,
  TranslocoPipe,
  TranslocoPluralPipe,
  TranslocoService,
} from '@console/shared/i18n';
import { Chip, ChipTone, Icon, Meter, staggerIndex, TeamGlyph } from '@console/shared/ui';
import { safeGitHubUrl } from '@console/shared/utils';
import {
  isSnoozeActive,
  NOT_SNOOZED,
  PERMISSION_NOT_ACCEPTED_PROBLEM,
  type SnoozeDto,
} from '@shared/contracts';

/** The custom property the tile's footer reads to keep the actions' width free. */
export const ACTIONS_WIDTH = '--tile-actions-w';

/** Not read in this request: the Worker's subrequest budget ran out first; the next request continues. */
export const OVERVIEW_PENDING_PROBLEM = 'github-request-budget';

const KNOWN_PROBLEMS: ReadonlySet<string> = new Set([
  'github-app-not-installed',
  PERMISSION_NOT_ACCEPTED_PROBLEM,
  'project-config-invalid',
  'github-rate-limit',
  'project-invalid',
]);

/**
 * One project on the overview (#27, Paper Desk direction): name and team state, the sprint and its demo day, done /
 * total with a meter, what waits for the owner and whether setup is unfinished. The whole tile is the link to the
 * project's board; a project that could not be read says why in its own tile and still links there. A project whose
 * notifications are snoozed says so under the rest with the struck bell (#222). Controls projected as
 * `[tc-tile-actions]` sit inside the card, outside the link (a link holds no button): on the footer line, which keeps
 * their width free (#1145 X8), or on a row of their own when the tile ends with a problem or a snooze line.
 * Under «Пульт» (#1182) the name has the project's hue dot and the team state its glyph; Paper Desk shows neither.
 * The project name and the sprint title are interpolated only, never bound as HTML.
 */
@Component({
  selector: 'tc-overview-tile',
  imports: [Chip, Icon, LocalNumberPipe, Meter, RouterLink, TeamGlyph, TranslocoPipe, TranslocoPluralPipe],
  template: `
    @let row = project();
    <a class="ov" [routerLink]="boardUrl()" data-testid="overview-row" [attr.data-project]="row.slug">
      <span class="ov__top" [style.--ov-hue]="hueColor()">
        <span
          class="ov__hue tc-pult-only"
          aria-hidden="true"
          data-testid="hue"
          [attr.data-hue]="hue()"
        ></span>
        <span class="ov__name">{{ row.name }}</span>
        @if (row.kind === 'read') {
          <tc-team-glyph class="ov__glyph tc-pult-only" name="orchestrator" size="sm" />
          <!-- #1423 S9a (UX audit B4): the status chips stand together in the header; «В работе» gives way to the
               setup a project still needs, while a paused or failing team still says so beside it. -->
          @if (!(row.setup && team() === 'running')) {
            <tc-chip dot [tone]="teamTone()" data-testid="team" [attr.data-team]="team()">{{
              'overview.team.' + team() | transloco
            }}</tc-chip>
          }
          @if (row.setup) {
            <tc-chip tone="warning" data-testid="setup">{{ 'overview.setup' | transloco }}</tc-chip>
          }
        }
      </span>
      @if (row.kind === 'read') {
        <span class="ov__line" data-testid="sprint">
          @if (row.sprint; as sprint) {
            <span dir="auto">{{ sprint.title }}</span> ·
            {{ 'overview.demo' | transloco: { date: demoDate() } }}
          } @else {
            {{ 'overview.noSprint' | transloco }}
          }
        </span>
        @if (row.sprint; as sprint) {
          @if (countdown(); as days) {
            <span
              class="ov__countdown"
              [class.ov__countdown--today]="days.n === 0"
              data-testid="countdown"
              [attr.data-days]="days.n"
            >
              @if (days.n === 0) {
                {{ 'overview.countdownToday' | transloco }}
              } @else {
                {{ 'overview.countdown' | translocoPlural: days.n }}
              }
            </span>
          }
          <tc-meter
            class="ov__meter"
            appear
            [style.--i]="meterIndex()"
            [value]="sprint.shipped"
            [max]="sprint.planned"
          />
        }
        <span class="ov__foot">
          <span class="ov__progress" data-testid="progress">
            @if (row.sprint; as sprint) {
              {{
                'overview.done'
                  | transloco: { done: (sprint.shipped | localNumber), total: (sprint.planned | localNumber) }
              }}
            }
          </span>
          @if (waiting() > 0) {
            <!-- A number with its words (#275 §7.10): a bare «9» said nothing. -->
            <tc-chip tone="accent" data-testid="needs-you">{{
              'overview.waiting' | translocoPlural: waiting()
            }}</tc-chip>
          }
        </span>
      } @else if (row.problem === pendingProblem) {
        <span
          class="ov__problem ov__problem--pending"
          data-testid="problem"
          [attr.data-problem]="row.problem"
        >
          <tc-icon name="clock" size="sm" />
          {{ 'overview.pending' | transloco }}
        </span>
      } @else {
        <span class="ov__problem" data-testid="problem" [attr.data-problem]="row.problem">
          <tc-icon name="alert" size="sm" />
          {{ 'overview.problem.lead' | transloco: { reason: problemReason() } }}
        </span>
      }
      @if (snoozeLine(); as line) {
        <span class="ov__snoozed" data-testid="snoozed">
          <tc-icon name="bell-off" size="sm" />
          {{ line }}
        </span>
      }
    </a>
    @if ((row.kind === 'read' && row.setup) || goalLine() !== null) {
      @let hasSetup = row.kind === 'read' && row.setup;
      @let line = goalLine();
      <!-- #1547 P1-4 (amended by REVIEW/QA #1591/#1596, tracked as #1592): the setup row and the goal line are
           independent and may both apply; they share one row of a fixed height instead of stacking as two, so
           every card keeps at most one trailing row — the invariant visual-consistency.e2e.ts checks across a
           row of cards with a different mix of the two. Each half shrinks with an ellipsis and never wraps, so
           having both never hides either. -->
      <div class="ov-goal" [class.ov-goal--split]="hasSetup && line !== null">
        @if (hasSetup) {
          <!-- The card's own link holds no link, so the chip above cannot open the checklist itself — this half
               does, the way Needs you opens a raw GitHub URL (#1423 C3): target=_blank with the external-link
               treatment, or plain text when the row names none, or the parser refuses it (safeGitHubUrl). -->
          @if (setupLink(); as url) {
            <a
              class="ov-goal__half ov-goal--busy"
              data-testid="overview-setup"
              [href]="url"
              target="_blank"
              rel="noopener noreferrer"
            >
              <tc-icon class="ov-goal__flag" name="alert" size="sm" />
              <span class="ov-goal__text"
                >{{ 'settings.setup.openSetup' | transloco
                }}<span class="tc-sr-only"> {{ 'push.arrive.external' | transloco }}</span></span
              >
              <tc-icon class="ov-goal__chevron" name="external" size="sm" />
            </a>
          } @else {
            <span class="ov-goal__half ov-goal--busy" data-testid="overview-setup">
              <tc-icon class="ov-goal__flag" name="alert" size="sm" />
              <span class="ov-goal__text">{{ 'settings.setup.openSetup' | transloco }}</span>
            </span>
          }
        }
        @if (line !== null) {
          <!-- #1324 §2.2: its own link, outside the card's board link (a link holds no link). -->
          <a
            class="ov-goal__half"
            data-testid="overview-goal"
            [class.ov-goal--busy]="line.isBusy"
            [class.ov-goal--clear]="line.isClear"
            [attr.data-goal]="line.key"
            [routerLink]="goalUrl()"
            [attr.aria-label]="'goal.overview.aria' | transloco: { name: row.name, line: line.text }"
          >
            <tc-icon class="ov-goal__flag" name="flag" size="sm" />
            <span class="ov-goal__text">{{ line.text }}</span>
            <tc-icon class="ov-goal__chevron" name="chevron-right" size="sm" />
          </a>
        }
      </div>
    }
    <ng-content select="[tc-tile-actions]" />
  `,
  styleUrl: './overview-tile.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OverviewTile {
  private readonly transloco = inject(TranslocoService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    const destroyRef = inject(DestroyRef);
    // The footer reserves the actions' width so its chips never run under the button; the width follows the locale.
    // A consumer may project the actions later (an `@if`) or swap them, so the tile follows its children too (#1246).
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') {
        return;
      }
      const host = this.host.nativeElement;
      let watched: HTMLElement | null = null;
      const sizes = new ResizeObserver(() => {
        if (watched !== null) {
          host.style.setProperty(ACTIONS_WIDTH, `${watched.getBoundingClientRect().width}px`);
        }
      });
      const follow = (): void => {
        const actions = host.querySelector<HTMLElement>(':scope > [tc-tile-actions]');
        if (actions === watched) {
          return;
        }
        if (watched !== null) {
          sizes.unobserve(watched);
        }
        watched = actions;
        if (actions === null) {
          host.style.removeProperty(ACTIONS_WIDTH);
        } else {
          sizes.observe(actions);
        }
      };
      follow();
      const children = new MutationObserver(follow);
      children.observe(host, { childList: true });
      destroyRef.onDestroy(() => {
        children.disconnect();
        sizes.disconnect();
      });
    });
  }

  protected readonly pendingProblem = OVERVIEW_PENDING_PROBLEM;

  readonly project = input.required<OverviewProject>();
  /** Items waiting for the owner, less the ones answered from this device while GitHub still lists them. */
  readonly waiting = input(0);
  /** The project's snooze (#221); shown while it mutes at `now`. */
  readonly snooze = input<SnoozeDto>(NOT_SNOOZED);
  /** The card's place in the list, so neighbouring meters fill one after another (#359). */
  readonly index = input(0);
  /** The page's clock, so a snooze that ends while the page is open loses its line. */
  readonly now = input(Date.now());

  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  protected readonly hue = computed(() => projectHueOf(this.project().slug));
  protected readonly hueColor = computed(() => `var(--role-${this.hue()})`);

  protected readonly boardUrl = computed(() => spaceUrlOf(this.project().slug, 'board'));
  protected readonly goalUrl = computed(() => spaceUrlOf(this.project().slug, 'goal'));
  /**
   * «Нужна настройка» (#1547 P1-4, amended by REVIEW/QA on #1591, #1592): the owner checklist the row's own
   * `setupUrl` names (#1594 may later put a reviewer-logins step for this inside the console; until then the
   * card points straight at the checklist, like Needs you's other raw GitHub links). `null` when the row has no
   * such URL, or it is not a page on github.com (`safeGitHubUrl`, never taken on trust from the server).
   */
  protected readonly setupLink = computed(() => {
    const row = this.project();
    return row.kind === 'read' ? safeGitHubUrl(row.setupUrl) : null;
  });

  /** «До цели · мешает: 3» (#1324 §2.2), for a project that was read; the number is in the text, never a colour only. */
  protected readonly goalLine = computed(() => {
    const row = this.project();
    if (row.kind !== 'read') {
      return null;
    }
    const lang = this.lang();
    const line = overviewGoalLineOf(row.goal);
    const params = line.n === null ? {} : { n: localNumberOf(line.n, lang) };
    return { ...line, text: this.transloco.translate(line.key, params) };
  });

  /** The team as every screen of the project words it (#1545); `null` for a project that could not be read. */
  protected readonly team = computed(() => {
    const row = this.project();
    return row.kind === 'read' ? overviewTeamOf(row) : null;
  });
  protected readonly teamTone = computed<ChipTone>(() => {
    const team = this.team();
    return team === null ? 'neutral' : TEAM_SHOWN_TONES[team];
  });

  protected readonly demoDate = computed(() => {
    const lang = this.lang();
    const row = this.project();
    return row.kind === 'read' && row.sprint !== null ? localDayOf(demoDayOf(row.sprint.dueOn), lang) : '';
  });

  /** Whole days to the demo day on the page's clock; `null` without a sprint or once the demo has passed. */
  protected readonly countdown = computed<{ readonly n: number } | null>(() => {
    const row = this.project();
    if (row.kind !== 'read' || row.sprint === null) {
      return null;
    }
    const days = daysUntilDemo(row.sprint.dueOn, new Date(this.now()));
    return days < 0 ? null : { n: days };
  });

  /** This card's place in the stagger, held at the shared cap (#359; #506's `--stagger` token does the timing, in CSS). */
  protected readonly meterIndex = computed(() => staggerIndex(this.index()));

  protected readonly snoozeLine = computed<string | null>(() => {
    const snooze = this.snooze();
    const nowMs = this.now();
    const lang = this.lang();
    if (!snooze.snoozed || !isSnoozeActive(snooze, nowMs)) {
      return null;
    }
    if (snooze.until === null) {
      return this.transloco.translate('overview.snoozed');
    }
    const when = snoozeWhenOf(snooze.until, lang, nowMs);
    return this.transloco.translate('overview.snoozedUntil', {
      until: this.transloco.translate(when.key, when.params),
    });
  });

  protected readonly problemReason = computed(() => {
    this.lang();
    const row = this.project();
    const problem = row.kind === 'failed' && KNOWN_PROBLEMS.has(row.problem) ? row.problem : 'other';
    return this.transloco.translate(`overview.problem.${problem}`);
  });
}
