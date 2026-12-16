import { DOCUMENT } from '@angular/common';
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
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  dayHeadingOf,
  DECISION_SEARCH_DEBOUNCE_MS,
  decisionDayGroupsOf,
  decisionFiltersOf,
  DecisionLogStore,
  decisionQueryParamsOf,
  hasDecisionFilters,
  NO_DECISION_FILTERS,
  searchTermsOf,
  type DecisionLogFilters,
} from '@console/entities/decision-log';
import { NoticesStore } from '@console/entities/notice';
import { DecisionImportBanner, DecisionImportStore } from '@console/features/import-decisions';
import { ProjectsStore } from '@console/entities/project';
import { RunnersStore } from '@console/entities/runner';
import type { SupersedeMarked } from '@console/features/supersede-decision';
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
  FieldControl,
  Icon,
  markArrival,
  Select,
  StateBlock,
  type Arrival,
  type SelectOption,
} from '@console/shared/ui';
import {
  ASK_CATEGORIES,
  DECISION_LOG_NO_EPIC,
  type DecisionLogEntryDto,
  type OwnerCategory,
} from '@shared/contracts';
import { DecisionEntry } from './decision-entry';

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

interface EpicOption {
  readonly value: string;
  readonly label: string;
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
    FieldControl,
    Icon,
    LocalDayPipe,
    LocalTimePipe,
    RouterLink,
    Select,
    StateBlock,
    TranslocoPipe,
  ],
  templateUrl: './decision-log.html',
  styleUrl: './decision-log.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DecisionLog {
  protected readonly store = inject(DecisionLogStore);
  /** The owner's import state: the empty state offers the import until it is done (#1327 S4). */
  protected readonly imports = inject(DecisionImportStore);
  private readonly notices = inject(NoticesStore);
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

  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');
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
  /** Owner copy and owner-only kinds once the Worker says the caller owns an account (the notices inbox). */
  protected readonly isOwner = computed(() => this.notices.status() === 'ready');
  /** Accounts where the caller is only a member: no «Отметить как заменённое» there (the API's 403 is the backstop). */
  private readonly memberAccounts = computed(
    () =>
      new Set(
        this.runners
          .memberships()
          .filter((account) => account.role !== 'owner')
          .map((account) => account.id),
      ),
  );
  protected readonly terms = computed(() => searchTermsOf(this.store.filters().q));
  protected readonly hasFilters = computed(() => hasDecisionFilters(this.filters()));
  protected readonly groups = computed(() => decisionDayGroupsOf(this.store.entries()));
  protected readonly projectOptions = computed(() =>
    [...this.projects.active()].sort((a, b) => a.displayName.localeCompare(b.displayName)),
  );
  protected readonly kindOptions = computed(() => (this.isOwner() ? ASK_CATEGORIES : MEMBER_KINDS));
  /** Epics of the chosen project as the log has met them (the log stores epic numbers only). */
  private readonly seenEpics = signal<ReadonlyMap<string, ReadonlySet<number>>>(new Map());
  protected readonly epicOptions = computed((): readonly EpicOption[] => {
    const { project, epic } = this.filters();
    if (project === null) {
      return [];
    }
    const numbers = new Set(this.seenEpics().get(project) ?? []);
    if (typeof epic === 'number') {
      numbers.add(epic);
    }
    const prefix = this.projects.active().find((row) => row.slug === project)?.keyPrefix ?? null;
    return [...numbers]
      .sort((a, b) => a - b)
      .map((n) => ({
        value: String(n),
        label: prefix === null ? `#${String(n)}` : `${prefix}-${String(n)}`,
      }));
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
  /** The three filter pickers: «all» is `''`, the one value a filter cannot hold. */
  protected readonly projectChoices = computed((): readonly SelectOption[] => {
    this.lang();
    return [
      { value: '', label: this.transloco.translate('decisions.filter.projectAll') },
      ...this.projectOptions().map((project) => ({ value: project.slug, label: project.displayName })),
    ];
  });
  protected readonly epicChoices = computed((): readonly SelectOption[] => {
    this.lang();
    return [
      { value: '', label: this.transloco.translate('decisions.filter.epicAll') },
      { value: this.noEpic, label: this.transloco.translate('decisions.filter.epicNone') },
      ...this.epicOptions(),
    ];
  });
  protected readonly kindChoices = computed((): readonly SelectOption[] => {
    this.lang();
    return [
      { value: '', label: this.transloco.translate('decisions.filter.kindAll') },
      ...this.kindOptions().map((kind) => ({
        value: kind,
        label: this.transloco.translate(`decisions.kind.${kind}`),
      })),
    ];
  });
  protected readonly now = signal(new Date());

  constructor() {
    void this.notices.ready();
    void this.projects.ready();
    const destroyRef = inject(DestroyRef);
    let watchesImports = false;
    effect(() => {
      // Owner only: a member's read of a project's import would be a 403 per project.
      if (this.isOwner() && !watchesImports) {
        watchesImports = true;
        untracked(() => {
          this.imports.watch(destroyRef);
          void this.runners.ready();
        });
      }
    });
    effect(() => {
      const filters = this.filters();
      const focus = this.focus();
      untracked(() => {
        if (this.document.activeElement !== this.search()?.nativeElement) {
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
      const { project } = this.store.filters();
      const entries = this.store.entries();
      untracked(() => {
        if (project === null) {
          return;
        }
        const epics = new Set(this.seenEpics().get(project) ?? []);
        const before = epics.size;
        for (const entry of entries) {
          if (entry.epic !== null) {
            epics.add(entry.epic.number);
          }
        }
        if (epics.size !== before) {
          this.seenEpics.update((map) => new Map(map).set(project, epics));
        }
      });
    });
    const onReturn = (): void => {
      if (this.document.visibilityState === 'visible') {
        void this.store.refresh();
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

  /** The owner of the entry's account may mark it «Заменено»; a member never sees the action. */
  protected canMark(entry: DecisionLogEntryDto): boolean {
    if (!this.isOwner()) {
      return false;
    }
    const accountId = this.projects
      .active()
      .find((project) => project.slug === entry.project.slug)?.accountId;
    return accountId === undefined || !this.memberAccounts().has(accountId);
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

  protected onEnter(event: Event): void {
    event.preventDefault();
    if (this.debounce !== null) {
      clearTimeout(this.debounce);
      this.debounce = null;
    }
    this.navigate({ ...this.filters(), q: this.text() }, true);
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
    const epic = value === '' ? null : value === DECISION_LOG_NO_EPIC ? DECISION_LOG_NO_EPIC : Number(value);
    this.navigate({ ...this.filters(), epic });
  }

  protected onKind(value: string): void {
    const kind = (ASK_CATEGORIES as readonly string[]).includes(value) ? (value as OwnerCategory) : null;
    this.navigate({ ...this.filters(), kind });
  }

  protected resetFilters(): void {
    this.text.set('');
    this.navigate(NO_DECISION_FILTERS);
    this.search()?.nativeElement.focus();
  }

  protected removeItem(): void {
    this.navigate({ ...this.filters(), item: null });
    this.search()?.nativeElement.focus();
  }

  protected retry(): void {
    void this.read(this.filters(), this.focus());
  }

  protected retryRefresh(): void {
    void this.store.refresh();
  }

  protected async more(): Promise<void> {
    const first = await this.store.more();
    this.announceShown();
    if (first !== null) {
      this.afterRender(() => this.titleOf(first)?.focus());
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
