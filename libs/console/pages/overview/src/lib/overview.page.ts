import { LiveAnnouncer } from '@angular/cdk/a11y';
import { Dialog } from '@angular/cdk/dialog';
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
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import {
  ADD_PROJECT_FRAGMENT,
  AnsweredItems,
  OverviewApi,
  overviewTeamOf,
  ProjectsStore,
  UnexpectedOverviewResponse,
  type OverviewProject,
} from '@console/entities/project';
import { TeamStatusStore } from '@console/entities/team-run';
import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import { LocalNumberPipe, TranslocoPipe, TranslocoPluralPipe, TranslocoService } from '@console/shared/i18n';
import { PersistedStateStore } from '@console/shared/persisted-state';
import {
  Banner,
  Button,
  Icon,
  injectRetryFocus,
  isPhoneSignal,
  LiveDot,
  Monitor,
  Sheet,
  SrOnlyWithTopBar,
  StateBlock,
} from '@console/shared/ui';
import {
  CommandsPane,
  CommandsSheet,
  isCommandsShortcut,
  type CommandsProject,
} from '@console/widgets/commands-panel';
import { AddProjectLauncher, GitHubRepositoriesLine } from '@console/widgets/github-repositories';
import { NOT_SNOOZED, type OverviewMergedDto, type SnoozeDto } from '@shared/contracts';
import { OVERVIEW_PENDING_PROBLEM, OverviewTile } from './overview-tile';

/** A snooze that ends while the page is open loses its line within this. */
const SNOOZE_TICK_MS = 30_000;

export type OverviewFailure = 'rate-limited' | 'offline' | 'unavailable';

const OVERVIEW_FAILURES: HttpFailureTable<OverviewFailure> = {
  sessionExpired: 'unavailable',
  offline: 'offline',
  bySlug: { 'github-rate-limit': 'rate-limited' },
  byStatus: { 429: 'rate-limited' },
  otherwise: 'unavailable',
};

type OverviewState =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly projects: readonly OverviewProject[];
      /** The hero's merged figures (#1299), from the same read; `null` when there is nothing to count yet. */
      readonly merged: OverviewMergedDto | null;
    }
  | { readonly kind: 'failed'; readonly failure: OverviewFailure };

/** The «Пульт» hero's figures from the overview read (#1182): teams at work, items waiting for the owner. */
export interface OverviewPulse {
  readonly running: number;
  readonly waiting: number;
}

interface TileRow {
  readonly project: OverviewProject;
  readonly waiting: number;
  readonly snooze: SnoozeDto;
}

/**
 * `/overview` (#27, ADR 0001 decision 24): every active project at a glance, read-only, from one request. Projects
 * with something for the owner — or that could not be read — come first, the quiet ones below (Paper Desk
 * direction). Tapping a project opens its board. When the Worker's request budget left some projects unread, they
 * say so in their tile and "Load the rest" asks again; the Worker continues from its cache. The page holds projects
 * only (#1423 O2): one line under the cards, «Доступны на GitHub: N», opens the Add project sheet with the
 * repositories to add from (#194), and every "Add project" entry point (`ADD_PROJECT_URL`) lands here and opens it.
 * Each card has its own Commands (#222): the same panel as the space's, a pane on a wide screen (K on a focused card
 * opens it for that card) and a bottom sheet on the phone; closing it returns focus to that card's button.
 */
@Component({
  selector: 'tc-overview-page',
  imports: [
    Banner,
    Button,
    CommandsPane,
    GitHubRepositoriesLine,
    Icon,
    LiveDot,
    LocalNumberPipe,
    Monitor,
    NgTemplateOutlet,
    OverviewTile,
    SrOnlyWithTopBar,
    StateBlock,
    TranslocoPipe,
    TranslocoPluralPipe,
  ],
  templateUrl: './overview.page.html',
  styleUrl: './overview.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKeydown($event)' },
})
export class OverviewPage {
  private readonly api = inject(OverviewApi);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly persisted = inject(PersistedStateStore);
  private readonly answered = inject(AnsweredItems);
  private readonly errors = inject(ErrorHandler);
  protected readonly projects = inject(ProjectsStore);
  private readonly addProject = inject(AddProjectLauncher);
  private readonly sheet = inject(Sheet);
  private readonly dialog = inject(Dialog);
  private readonly teamStatus = inject(TeamStatusStore);
  private readonly transloco = inject(TranslocoService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly restoreRetryFocus = injectRetryFocus();

  protected readonly isPhone = isPhoneSignal();
  protected readonly now = signal(Date.now());
  /** The card whose Commands pane is open on a wide screen. */
  protected readonly openSlug = signal<string | null>(null);

  protected readonly state = signal<OverviewState>({ kind: 'loading' });
  /** A reload keeps the rows on screen; only the action shows it is busy. */
  protected readonly reloading = signal(false);
  private loadToken = 0;
  private readonly isPult = computed(() => this.persisted.skin() === 'pult');
  /** «влито сегодня» and «за 30 дней» (#1257): the overview read's own summary (#1299), no read of their own. */
  private readonly merged = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.merged : null;
  });
  protected readonly mergedToday = computed(() => this.merged()?.today ?? null);
  protected readonly mergedMonth = computed(() => this.merged()?.month ?? null);
  /** What the hero last said to a screen reader: a reload with the same figures stays quiet. */
  private announcedHero: string | null = null;

  private readonly rows = computed<TileRow[]>(() => {
    const state = this.state();
    if (state.kind !== 'ready') {
      return [];
    }
    return state.projects.map((project) => ({
      project,
      waiting:
        project.kind === 'read'
          ? project.needsYou.filter((number) => !this.answered.has(project.slug, number)).length
          : 0,
      // The registry list is the live copy: a snooze changed from the panel shows at once (#221's applySnooze).
      snooze:
        this.projects.bySlug(project.slug)?.snooze ??
        (project.kind === 'read' ? project.snooze : NOT_SNOOZED),
    }));
  });

  protected readonly paneProject = computed<CommandsProject | null>(() => {
    const slug = this.openSlug();
    const row = slug === null ? undefined : this.rows().find((candidate) => candidate.project.slug === slug);
    return row === undefined ? null : this.commandsProjectOf(row.project);
  });

  protected readonly count = computed(() => this.rows().length);
  protected readonly pulse = computed<OverviewPulse>(() => {
    const pulse = { running: 0, waiting: 0 };
    for (const { project, waiting } of this.rows()) {
      pulse.waiting += waiting;
      // #1545: a console-tracker team counts only while a run is on and a runner can take it, as its board says.
      if (project.kind === 'read' && overviewTeamOf(project) === 'running') {
        pulse.running += 1;
      }
    }
    return pulse;
  });
  /** One grid (#1423 O2): projects that need the owner first, the quiet ones after them, dimmed. */
  protected readonly tiles = computed(() => {
    const rows = this.rows().map((row) => ({ row, isQuiet: this.isQuiet(row) }));
    return [...rows.filter((tile) => !tile.isQuiet), ...rows.filter((tile) => tile.isQuiet)];
  });
  protected readonly isPartial = computed(() =>
    this.rows().some(
      (row) => row.project.kind === 'failed' && row.project.problem === OVERVIEW_PENDING_PROBLEM,
    ),
  );
  protected readonly failure = computed(() => {
    const state = this.state();
    return state.kind === 'failed' ? state.failure : null;
  });

  constructor() {
    // The registry decides between the empty state and the overview; read the overview once it has projects, and
    // again whenever its active projects change — an add from "Available on GitHub" below (#242) or an archive —
    // so the tiles agree with the switcher without a reload. The tiles stay on screen while it reloads.
    let readFor: string | null = null;
    effect(() => {
      if (this.projects.status() !== 'ready' || !this.projects.hasProjects()) {
        return;
      }
      const slugs = [...this.projects.activeSlugs()].sort().join(' ');
      if (slugs !== readFor) {
        // The first read may be one Needs you just made (#1423 S9b); a changed list is read anew.
        const fresh = readFor !== null;
        readFor = slugs;
        untracked(() => void this.load(fresh));
      }
    });
    const tick = setInterval(() => this.now.set(Date.now()), SNOOZE_TICK_MS);
    inject(DestroyRef).onDestroy(() => {
      this.loadToken += 1;
      clearInterval(tick);
    });
    effect(() => {
      if (this.isPhone()) {
        untracked(() => this.openSlug.set(null));
      }
    });

    // Every "Add project" entry point lands here with #add-project and opens the Add project sheet. The fragment is
    // dropped first, so the next entry point is a new navigation and opens it again.
    const router = inject(Router);
    inject(ActivatedRoute)
      .fragment.pipe(takeUntilDestroyed())
      .subscribe((fragment) => {
        if (fragment === ADD_PROJECT_FRAGMENT) {
          void this.openAddProject(router);
        }
      });
  }

  protected showAddProject(): void {
    this.addProject.show();
  }

  private async openAddProject(router: Router): Promise<void> {
    await router.navigate([], { replaceUrl: true });
    this.addProject.show();
  }

  protected async reload(): Promise<void> {
    if (this.state().kind !== 'ready') {
      this.state.set({ kind: 'loading' });
    }
    await this.load(true);
    this.restoreRetryFocus();
  }

  /** The card's Commands: the sheet on the phone; on a wide screen the pane, toggled, or moved to this card. */
  protected toggleCommands(row: OverviewProject): void {
    const project = this.commandsProjectOf(row);
    if (this.isPhone()) {
      void this.teamStatus.load(project.slug);
      // The sheet restores focus to the button that opened it.
      this.sheet.open(CommandsSheet, {
        title: this.transloco.translate('commands.title', { name: project.name }),
        data: project,
      });
      return;
    }
    if (this.openSlug() === project.slug) {
      this.closePane();
      return;
    }
    void this.teamStatus.load(project.slug);
    this.openSlug.set(project.slug);
    afterNextRender(() => this.query('.tc-commands-pane .cp__title')?.focus(), { injector: this.injector });
  }

  protected closePane(): void {
    const slug = this.openSlug();
    this.openSlug.set(null);
    if (slug !== null) {
      afterNextRender(() => this.query(`[data-commands-for="${CSS.escape(slug)}"]`)?.focus(), {
        injector: this.injector,
      });
    }
  }

  /**
   * On a wide screen K opens Commands for the card that holds focus (its link or its button), and closes the pane
   * from inside it; elsewhere on the page K is left alone. Escape closes the pane from inside.
   */
  protected onKeydown(event: KeyboardEvent): void {
    if (this.isPhone() || this.dialog.openDialogs.length > 0 || event.defaultPrevented) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const isInPane = Boolean(target?.closest('.tc-commands-pane'));
    if (event.key === 'Escape' && isInPane && this.openSlug() !== null) {
      event.preventDefault();
      this.closePane();
      return;
    }
    if (!isCommandsShortcut(event)) {
      return;
    }
    const slug = target?.closest('[data-card-slug]')?.getAttribute('data-card-slug') ?? null;
    const row = slug === null ? undefined : this.rows().find((candidate) => candidate.project.slug === slug);
    if (row !== undefined) {
      event.preventDefault();
      this.toggleCommands(row.project);
    } else if (isInPane && this.openSlug() !== null) {
      event.preventDefault();
      this.closePane();
    }
  }

  private commandsProjectOf(row: OverviewProject): CommandsProject {
    return { slug: row.slug, name: row.name, repo: this.projects.bySlug(row.slug)?.repo ?? '' };
  }

  private query(selector: string): HTMLElement | null {
    return this.host.nativeElement.querySelector<HTMLElement>(selector);
  }

  /**
   * A team that stopped itself (`failing`) or whose run log cannot be trusted (`unknown`) stays with the projects
   * that need attention even with no open question (#170): the owner's own pause is still "no questions for you".
   */
  private isQuiet(row: TileRow): boolean {
    return (
      row.project.kind === 'read' &&
      row.waiting === 0 &&
      row.project.team !== 'failing' &&
      row.project.team !== 'unknown'
    );
  }

  private async load(fresh: boolean): Promise<void> {
    const token = ++this.loadToken;
    this.reloading.set(true);
    try {
      const { projects, merged } = await this.api.load(undefined, { fresh });
      if (token === this.loadToken) {
        this.state.set({ kind: 'ready', projects, merged });
        this.announceHero();
        // The overview is the fresher read: the sidebar's bell follows it, and so do the cards.
        for (const project of projects) {
          if (project.kind === 'read') {
            this.projects.applySnooze(project.slug, project.snooze);
          }
        }
      }
    } catch (error: unknown) {
      if (token === this.loadToken) {
        this.state.set({ kind: 'failed', failure: this.failureOf(error) });
      }
    } finally {
      if (token === this.loadToken) {
        this.reloading.set(false);
      }
    }
  }

  /**
   * The hero's figures arrive with the page, inside a region that did not exist a moment before, so a screen reader
   * would not hear them: they are said once through the shared live announcer, politely, and again only when changed.
   */
  private announceHero(): void {
    if (!this.isPult()) {
      return;
    }
    const unknown = this.transloco.translate('overview.hero.unknown');
    const { running, waiting } = this.pulse();
    const text = this.transloco.translate('overview.hero.announce', {
      running,
      waiting,
      today: this.mergedToday() ?? unknown,
      month: this.mergedMonth() ?? unknown,
    });
    if (text !== this.announcedHero) {
      this.announcedHero = text;
      void this.announcer.announce(text, 'polite');
    }
  }

  private failureOf(error: unknown): OverviewFailure {
    if (!(error instanceof HttpErrorResponse)) {
      // A bad response shape, or a bug: the generic failure, and the error handler gets the cause.
      if (!(error instanceof UnexpectedOverviewResponse)) {
        this.errors.handleError(error);
      }
      return 'unavailable';
    }
    return httpFailureOf(error, OVERVIEW_FAILURES).kind;
  }
}
