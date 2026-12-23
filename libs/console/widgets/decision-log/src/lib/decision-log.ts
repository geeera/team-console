import { DOCUMENT } from '@angular/common';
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
  viewChild,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  dayHeadingOf,
  DECISION_SEARCH_DEBOUNCE_MS,
  decisionDayGroupsOf,
  decisionFiltersOf,
  DecisionLogStore,
  decisionQueryParamsOf,
  epicChoiceOf,
  epicChoicesOf,
  epicChoiceValueOf,
  EpicFacets,
  hasDecisionFilters,
  NO_DECISION_FILTERS,
  searchTermsOf,
  type DecisionLogFilters,
  type DecisionLogViewer,
} from '@console/entities/decision-log';
import { DecisionImportBanner, DecisionImportStore } from '@console/features/import-decisions';
import { ProjectsStore } from '@console/entities/project';
import { accountWideRoleOf, projectAccountRoleOf, RunnersStore } from '@console/entities/runner';
import { canMarkSuperseded, type SupersedeMarked } from '@console/features/supersede-decision';
import {
  localDayOf,
  LocalDayPipe,
  LocalTimePipe,
  TranslocoPipe,
  TranslocoService,
} from '@console/shared/i18n';
import {
  Banner,
  Button,
  Field,
  Icon,
  markArrival,
  SearchField,
  Select,
  StateBlock,
  type Arrival,
  type SelectGroup,
  type SelectOption,
} from '@console/shared/ui';
import {
  ASK_CATEGORIES,
  DECISION_LOG_NO_EPIC,
  DECISION_LOG_NO_KIND,
  DECISION_LOG_QUERY_MAX,
  type DecisionLogEntryDto,
  type OwnerCategory,
  type ProjectDto,
} from '@shared/contracts';
import { DecisionEntry } from './decision-entry';
import { shownFilterValueOf } from './filter-chip';

/** What a member may filter on (#1327 Q2 a); the API refuses the other kinds to a member with 403. */
const MEMBER_KINDS: readonly OwnerCategory[] = ['scope', 'design'];
const FOCUS = /^[1-9][0-9]{0,15}$/;

interface Announcement {
  readonly key: string;
  readonly params: Readonly<Record<string, number | string>>;
}

/** Whether two reads ask for the same thing (the URL after a refused filter was dropped). */
function sameFilters(a: DecisionLogFilters, b: DecisionLogFilters): boolean {
  return JSON.stringify(decisionQueryParamsOf(a)) === JSON.stringify(decisionQueryParamsOf(b));
}

/**
 * The «Решения» list (#1327 S3, UX §4–§6, §9–§11): search, the three filters, the count, the entries by day and every
 * state of the page. The filters live in the URL, replaced (not pushed) while typing, so back leaves the page in one
 * step. Visibility is the API's: a member's counts and lists never include what they may not see.
 */
@Component({
  selector: 'tc-decision-log',
  imports: [
    DecisionImportBanner,
    Banner,
    Button,
    DecisionEntry,
    Field,
    FormsModule,
    Icon,
    LocalDayPipe,
    LocalTimePipe,
    RouterLink,
    SearchField,
    Select,
    StateBlock,
    TranslocoPipe,
  ],
  providers: [EpicFacets],
  templateUrl: './decision-log.html',
  styleUrl: './decision-log.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DecisionLog {
  protected readonly queryMax = DECISION_LOG_QUERY_MAX;
  protected readonly store = inject(DecisionLogStore);
  private readonly epicFacets = inject(EpicFacets);
  private readonly errorHandler = inject(ErrorHandler);
  /** The owner's import state: the empty state offers the import until it is done (#1327 S4). */
  protected readonly imports = inject(DecisionImportStore);
  private readonly projects = inject(ProjectsStore);
  private readonly runners = inject(RunnersStore);
  /** The URL a dropped filter was cleaned to: its navigation must not read the same list again. */
  private cleaned: DecisionLogFilters | null = null;
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly document = inject(DOCUMENT);
  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly search = viewChild(SearchField);
  private readonly searchHost = viewChild('search', { read: ElementRef<HTMLElement> });
  private readonly params = toSignal(this.route.queryParamMap, { requireSync: true });
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private arrival: Arrival | null = null;

  protected readonly filters = computed(() => decisionFiltersOf(this.params()));
  private readonly focus = computed(() => {
    const raw = this.params().get('focus');
    return raw !== null && FOCUS.test(raw) ? Number(raw) : null;
  });
  /** What the field shows; the URL follows it after the debounce. */
  protected readonly text = signal('');
  /** The polite status region's text: set once per completed read, never while typing. */
  protected readonly announcement = signal<Announcement | null>(null);
  /**
   * Owner copy and owner-only kinds once `GET /accounts` says the caller owns an account, as the API judges the
   * owner-only kinds (#1445); member copy once it says the caller only belongs. Until then, neither.
   */
  protected readonly viewer = computed((): DecisionLogViewer =>
    accountWideRoleOf(this.runners.memberships()),
  );
  protected readonly isOwner = computed(() => this.viewer() === 'owner');
  protected readonly terms = computed(() => searchTermsOf(this.store.filters().q));
  protected readonly hasFilters = computed(() => hasDecisionFilters(this.filters()));
  protected readonly groups = computed(() => decisionDayGroupsOf(this.store.entries()));
  /**
   * The archived projects (#1481): the log is history, so they stay filterable and named here although the rest of the
   * console no longer lists them. A failed read leaves the active ones and is asked again on return.
   */
  private readonly archived = signal<readonly ProjectDto[]>([]);
  private readonly archivedRead = signal<'pending' | 'done' | 'failed'>('pending');
  private readonly allProjects = computed(() => [...this.projects.active(), ...this.archived()]);
  /** Unknown role: the kinds both roles may filter on, plus the URL's own, so the picker can show it. */
  protected readonly kindOptions = computed((): readonly OwnerCategory[] => {
    const viewer = this.viewer();
    if (viewer !== 'unknown') {
      return viewer === 'owner' ? ASK_CATEGORIES : MEMBER_KINDS;
    }
    const { kind } = this.filters();
    return kind === null || kind === DECISION_LOG_NO_KIND || MEMBER_KINDS.includes(kind)
      ? MEMBER_KINDS
      : [...MEMBER_KINDS, kind];
  });
  /** Epics the loaded entries named, per project: the choices until (or if never) the facets answer. */
  private readonly seenEpics = signal<ReadonlyMap<string, ReadonlySet<number>>>(new Map());
  private readonly epicGroups = computed(() => {
    const { project, epic } = this.filters();
    const projects = this.allProjects();
    return epicChoicesOf({
      facets: this.epicFacets.of(project),
      seen: this.seenEpics(),
      project,
      epic: typeof epic === 'number' ? epic : null,
      keyPrefixOf: (slug) => projects.find((row) => row.slug === slug)?.keyPrefix ?? null,
    });
  });
  protected readonly epicValue = computed(() => {
    const { epic } = this.filters();
    return epic === null ? '' : String(epic);
  });
  protected readonly itemLabel = computed(() => {
    const { item } = this.filters();
    if (item === null) {
      return '';
    }
    const known = this.store.entries().find((entry) => entry.item.number === item);
    return known?.item.key ?? `#${String(item)}`;
  });
  protected readonly isEmpty = computed(
    () => this.store.status() === 'ready' && this.store.entries().length === 0,
  );
  protected readonly noEpic = DECISION_LOG_NO_EPIC;
  /** A chip's «all»: «Проект: Все» rather than «Проект: Все проекты». */
  private allShort(): string {
    return this.transloco.translate('ui.select.all');
  }
  /** The three filter pickers: «all» is `''`, the one value a filter cannot hold. */
  protected readonly projectPicker = computed(
    (): { options: readonly SelectOption[]; groups: readonly SelectGroup[] | null } => {
      this.lang();
      const optionsOf = (projects: readonly ProjectDto[]): readonly SelectOption[] =>
        [...projects]
          .sort((a, b) => a.displayName.localeCompare(b.displayName))
          .map((project) => ({ value: project.slug, label: project.displayName }));
      const active: readonly SelectOption[] = [
        { value: '', label: this.transloco.translate('decisions.filter.projectAll'), short: this.allShort() },
        ...optionsOf(this.projects.active()),
      ];
      const archived = optionsOf(this.archived());
      return {
        options: [...active, ...archived],
        groups:
          archived.length === 0
            ? null
            : [
                { options: active },
                { label: this.transloco.translate('decisions.filter.projectArchived'), options: archived },
              ],
      };
    },
  );
  /**
   * The project chip's value: «Все» for a `?project=` the list does not hold (#1439), the filter left as it is. Kept
   * as asked until the archived projects are read, so one of them never flashes «Все» first.
   */
  protected readonly projectChipValue = computed(() => {
    const { project } = this.filters();
    return this.archivedRead() === 'pending'
      ? (project ?? '')
      : shownFilterValueOf(project, this.projectPicker().options);
  });
  /**
   * «Все эпики», «Без эпика», then the epics: with a project chosen its own, flat; otherwise one group per project
   * (UX §5.2), each value carrying its project, since an epic number means nothing without one.
   */
  protected readonly epicPicker = computed(
    (): { options: readonly SelectOption[]; groups: readonly SelectGroup[] | null } => {
      this.lang();
      const { project } = this.filters();
      // Said on the first option, which the keyboard and a screen reader reach, unlike a line below the list (#1482).
      const partial = this.epicFacets.isTruncated(project)
        ? {
            hint: this.transloco.translate(
              project === null ? 'decisions.filter.epicPartial' : 'decisions.filter.epicPartialProject',
            ),
          }
        : {};
      const fixed: readonly SelectOption[] = [
        {
          value: '',
          label: this.transloco.translate('decisions.filter.epicAll'),
          short: this.allShort(),
          ...partial,
        },
        { value: this.noEpic, label: this.transloco.translate('decisions.filter.epicNone') },
      ];
      const groups = this.epicGroups();
      if (project !== null) {
        const epics = groups[0]?.epics ?? [];
        return {
          options: [...fixed, ...epics.map((epic) => ({ value: String(epic.number), label: epic.label }))],
          groups: null,
        };
      }
      const names = new Map(this.allProjects().map((row) => [row.slug, row.displayName]));
      const projectGroups = groups.map((group) => ({
        label: names.get(group.project) ?? group.project,
        options: group.epics.map((epic) => ({
          value: epicChoiceValueOf(group.project, epic.number),
          label: epic.label,
        })),
      }));
      const all = [{ options: fixed }, ...projectGroups];
      return {
        options: all.flatMap((group) => group.options),
        groups: projectGroups.length === 0 ? null : all,
      };
    },
  );
  protected readonly kindChoices = computed((): readonly SelectOption[] => {
    this.lang();
    // «Без вида» is the owner's: a member never sees an entry without a kind (#1445).
    const noKind =
      this.isOwner() || (this.viewer() === 'unknown' && this.filters().kind === DECISION_LOG_NO_KIND)
        ? [{ value: DECISION_LOG_NO_KIND, label: this.transloco.translate('decisions.filter.kindNone') }]
        : [];
    return [
      { value: '', label: this.transloco.translate('decisions.filter.kindAll'), short: this.allShort() },
      ...noKind,
      ...this.kindOptions().map((kind) => ({
        value: kind,
        label: this.transloco.translate(`decisions.kind.${kind}`),
      })),
    ];
  });
  protected readonly now = signal(new Date());

  constructor() {
    void this.projects.ready();
    void this.readArchived();
    void this.epicFacets.load();
    void this.runners.ready();
    const destroyRef = inject(DestroyRef);
    effect(() => {
      const { project } = this.filters();
      if (project !== null && this.epicFacets.isTruncated(project)) {
        untracked(() => void this.epicFacets.complete(project));
      }
    });
    let watchesImports = false;
    effect(() => {
      // Owner only: a member's read of a project's import would be a 403 per project.
      if (this.isOwner() && !watchesImports) {
        watchesImports = true;
        untracked(() => this.imports.watch(destroyRef));
      }
    });
    effect(() => {
      const filters = this.filters();
      const focus = this.focus();
      untracked(() => {
        if (!(this.searchHost()?.nativeElement.contains(this.document.activeElement) ?? false)) {
          this.text.set(filters.q);
        }
        const cleaned = this.cleaned;
        this.cleaned = null;
        if (cleaned !== null && focus === null && sameFilters(cleaned, filters)) {
          return;
        }
        this.now.set(new Date());
        void this.read(filters, focus);
      });
    });
    effect(() => {
      const entries = this.store.entries();
      untracked(() => {
        // Each entry's epic is filed under the entry's own project: the filter may hold none, or another.
        const seen = new Map(this.seenEpics());
        let changed = false;
        for (const entry of entries) {
          const epics = seen.get(entry.project.slug) ?? new Set<number>();
          if (entry.epic !== null && !epics.has(entry.epic.number)) {
            seen.set(entry.project.slug, new Set([...epics, entry.epic.number]));
            changed = true;
          }
        }
        if (changed) {
          this.seenEpics.set(seen);
        }
      });
    });
    const onReturn = (): void => {
      if (this.document.visibilityState === 'visible') {
        void this.store.refresh();
        this.retryScope();
      }
    };
    this.document.addEventListener('visibilitychange', onReturn);
    this.document.defaultView?.addEventListener('online', onReturn);
    inject(DestroyRef).onDestroy(() => {
      this.document.removeEventListener('visibilitychange', onReturn);
      this.document.defaultView?.removeEventListener('online', onReturn);
      if (this.debounce !== null) {
        clearTimeout(this.debounce);
      }
      this.arrival?.clear();
    });
  }

  /**
   * Whose words an entry shows (#1478): the reader's role in the entry's own account, not the account-wide one, so an
   * owner of one account who is a member of another reads «Слова владельца» there.
   */
  protected viewerOf(entry: DecisionLogEntryDto): DecisionLogViewer {
    const accountId = this.allProjects().find((project) => project.slug === entry.project.slug)?.accountId;
    return projectAccountRoleOf(this.runners.memberships(), accountId);
  }

  /** Only a loaded owner of the entry's own account may mark it «Заменено» (#1441); the API's 403 is the backstop. */
  protected canMark(entry: DecisionLogEntryDto): boolean {
    if (!this.isOwner()) {
      return false;
    }
    const accountId = this.projects
      .active()
      .find((project) => project.slug === entry.project.slug)?.accountId;
    return canMarkSuperseded(accountId, this.runners.memberships());
  }

  /** A stored mark: announce it and put focus on the earlier entry's new «Заменено решением …» link (UX §11). */
  protected onMarked(marked: SupersedeMarked): void {
    this.announceKey('decisions.supersede.done', {
      date: localDayOf(marked.earlier.decidedAt, this.transloco.getActiveLang()),
    });
    this.afterRender(() =>
      this.host.nativeElement
        .querySelector<HTMLElement>(
          `[data-decision-id="${String(marked.earlier.id)}"] [data-testid="decision-replaced-by"]`,
        )
        ?.focus(),
    );
  }

  protected dayHeading(day: string): ReturnType<typeof dayHeadingOf> {
    return dayHeadingOf(day, this.now());
  }

  /** The day as a date for the date pipes: local midnight of `YYYY-MM-DD`. */
  protected dateOf(day: string): Date {
    const [year, month, date] = day.split('-').map(Number);
    return new Date(year ?? 1970, (month ?? 1) - 1, date ?? 1);
  }

  protected onInput(value: string): void {
    this.text.set(value);
    if (this.debounce !== null) {
      clearTimeout(this.debounce);
    }
    this.debounce = setTimeout(() => {
      this.debounce = null;
      this.navigate({ ...this.filters(), q: value }, true);
    }, DECISION_SEARCH_DEBOUNCE_MS);
  }

  protected onEnter(value: string): void {
    if (this.debounce !== null) {
      clearTimeout(this.debounce);
      this.debounce = null;
    }
    this.text.set(value);
    this.navigate({ ...this.filters(), q: value }, true);
  }

  protected onProject(value: string): void {
    const filters = this.filters();
    const project = value === '' ? null : value;
    // An epic number belongs to one project; «Без эпика» holds for any.
    const resetsEpic = typeof filters.epic === 'number' && project !== filters.project;
    if (resetsEpic) {
      this.announceKey('decisions.filter.epicReset');
    }
    this.navigate({ ...filters, project, epic: resetsEpic ? null : filters.epic, item: null });
  }

  protected onEpic(value: string): void {
    const filters = this.filters();
    if (value === '' || value === DECISION_LOG_NO_EPIC) {
      this.navigate({ ...filters, epic: value === '' ? null : DECISION_LOG_NO_EPIC });
      return;
    }
    const choice = epicChoiceOf(value);
    if (choice === null) {
      return;
    }
    // A grouped choice names its project: picking it narrows the project too, as the API reads an epic per project.
    const project = choice.project ?? filters.project;
    this.navigate({
      ...filters,
      project,
      epic: choice.epic,
      item: project === filters.project ? filters.item : null,
    });
  }

  protected onKind(value: string): void {
    const kind =
      value === DECISION_LOG_NO_KIND
        ? DECISION_LOG_NO_KIND
        : (ASK_CATEGORIES as readonly string[]).includes(value)
          ? (value as OwnerCategory)
          : null;
    this.navigate({ ...this.filters(), kind });
  }

  protected resetFilters(): void {
    this.text.set('');
    this.navigate(NO_DECISION_FILTERS);
    this.search()?.focus();
  }

  protected removeItem(): void {
    this.navigate({ ...this.filters(), item: null });
    this.search()?.focus();
  }

  protected retry(): void {
    this.retryScope();
    void this.read(this.filters(), this.focus());
  }

  protected retryRefresh(): void {
    this.retryScope();
    void this.store.refresh();
  }

  protected async more(): Promise<void> {
    const first = await this.store.more();
    this.announceShown();
    this.focusAfterPage(first, () => this.store.entries().at(-1)?.id);
  }

  /** «Показать новее» (#1445): the newer page above a focused one; focus moves to its first entry. */
  protected async newer(): Promise<void> {
    const first = await this.store.newer();
    this.announceShown();
    this.focusAfterPage(first, () => this.store.entries()[0]?.id);
  }

  /**
   * Focus goes to the page's first new entry. A page of repeats alone adds none, and when it was the last one its
   * button is gone too (#1478): focus that fell to `<body>` with it goes to `edge`, the list's end the button stood at.
   */
  private focusAfterPage(first: number | null, edge: () => number | undefined): void {
    this.afterRender(() => {
      if (first !== null) {
        this.titleOf(first)?.focus();
        return;
      }
      const active = this.document.activeElement;
      const id = edge();
      if (id !== undefined && (active === null || active === this.document.body)) {
        this.titleOf(id)?.focus();
      }
    });
  }

  /** What the screen's scope needs and a failed read left out: whose log this is (#1478) and the archived projects. */
  private retryScope(): void {
    if (this.runners.status() === 'error' && this.runners.memberships().length === 0) {
      void this.runners.load();
    }
    if (this.archivedRead() === 'failed') {
      void this.readArchived();
    }
  }

  /** An HTTP failure is the network's (asked again on return); an answer of the wrong shape is a defect. */
  private async readArchived(): Promise<void> {
    try {
      const registered = await this.projects.registered();
      this.archived.set(registered.filter((project) => project.archivedAt !== null));
      this.archivedRead.set('done');
    } catch (error: unknown) {
      this.archivedRead.set('failed');
      if (!(error instanceof HttpErrorResponse)) {
        this.errorHandler.handleError(error);
      }
    }
  }

  private async read(filters: DecisionLogFilters, focus: number | null): Promise<void> {
    await this.store.load(filters, focus);
    const read = this.store.filters();
    if (focus === null && !sameFilters(read, filters)) {
      // A refused filter was dropped (UX §5.2): the URL follows what was read, replaced, without a second read.
      this.cleaned = read;
      this.text.set(read.q);
      this.navigate(read, true);
    }
    if (this.store.status() !== 'ready' || this.store.searchFailed()) {
      return;
    }
    if (focus !== null) {
      if (this.store.total() > this.store.entries().length) {
        this.announceShown();
      }
      this.afterRender(() => {
        const title = this.titleOf(focus);
        const article = title?.closest('article');
        if (title !== null && article instanceof HTMLElement) {
          this.arrival?.clear();
          this.arrival = markArrival(article, title);
        }
      });
      return;
    }
    if (hasDecisionFilters(filters)) {
      this.announceKey('decisions.found', { n: this.store.total() });
    }
  }

  private announceShown(): void {
    const n = this.store.entries().length;
    const total = this.store.total();
    this.announceKey(total > n ? 'decisions.shownOf' : 'decisions.shown', { n, total });
  }

  /** The status region is cleared first and filled after render, so the same text is announced again. */
  private announceKey(key: string, params: Readonly<Record<string, number | string>> = {}): void {
    this.announcement.set(null);
    this.afterRender(() => this.announcement.set({ key, params }));
  }

  private navigate(filters: DecisionLogFilters, replaceUrl = false): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: decisionQueryParamsOf(filters),
      queryParamsHandling: 'merge',
      replaceUrl,
    });
  }

  private titleOf(id: number): HTMLElement | null {
    return this.host.nativeElement.querySelector<HTMLElement>(`[data-decision-id="${String(id)}"] h3`);
  }

  private afterRender(run: () => void): void {
    afterNextRender(run, { injector: this.injector });
  }
}
