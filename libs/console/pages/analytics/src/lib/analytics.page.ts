import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import {
  AnalyticsMemory,
  AnalyticsStore,
  isAnalyticsEmpty,
  isMergedNews,
  type AnalyticsRequest,
} from '@console/entities/analytics';
import { ProjectsStore } from '@console/entities/project';
import { LocalTimePipe, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Segment, SegmentedRadio, Select, SrOnlyWithTopBar } from '@console/shared/ui';
import {
  AnalyticsDashboard,
  isAnalyticsSection,
  type AnalyticsSection,
} from '@console/widgets/analytics-dashboard';
import { ANALYTICS_RANGES, type AnalyticsRange } from '@shared/contracts';
import { map } from 'rxjs';
import {
  analyticsQueryParamsOf,
  analyticsRequestOf,
  analyticsSeenKeyOf,
  DEFAULT_ANALYTICS_RANGE,
} from './analytics-query';

/**
 * `/analytics` (#783 S3, S4): delivery, quality, spend and capacity of one project or of every project the owner
 * sees, on the «Пульт» canvas in both themes. The scope and range live in the URL (`?project=&range=`, shareable, the back button works);
 * the last choice and the «Таблицей» sections are remembered on the device and used when the URL says nothing.
 * Lazy: reached only through the route's `loadComponent`.
 */
@Component({
  selector: 'tc-analytics-page',
  imports: [
    AnalyticsDashboard,
    LocalTimePipe,
    Segment,
    SegmentedRadio,
    Select,
    SrOnlyWithTopBar,
    TranslocoPipe,
  ],
  templateUrl: './analytics.page.html',
  styleUrl: './analytics.page.css',
  providers: [AnalyticsStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-night' },
})
export class AnalyticsPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  private readonly memory = inject(AnalyticsMemory);
  private readonly projects = inject(ProjectsStore);
  protected readonly store = inject(AnalyticsStore);

  private readonly query = toSignal(this.route.queryParamMap.pipe(map((params) => params)));
  private readonly dictionary = toSignal(this.transloco.selectTranslation());

  /** What the URL asks for; `null` until it says anything, while the remembered choice is put into it. */
  protected readonly request = computed((): AnalyticsRequest | null => {
    const params = this.query();
    if (params === undefined || (!params.has('project') && !params.has('range'))) {
      return null;
    }
    return analyticsRequestOf(params.get('project'), params.get('range'));
  });

  /**
   * #1423 C5: nothing counted for the whole account yet — no scope or period to choose, the empty state carries the one
   * action. A project scope keeps them, so the way back to all projects stays on screen.
   */
  protected readonly isEmptyAccount = computed(() => {
    const data = this.store.data();
    return (
      this.store.status() === 'ready' &&
      data !== null &&
      isAnalyticsEmpty(data) &&
      (this.request()?.project ?? null) === null
    );
  });

  protected readonly ranges = computed(() =>
    ANALYTICS_RANGES.filter((range) => range !== 'sprint' || this.request()?.project != null),
  );

  /** The active projects, plus the one in the URL if the list does not hold it (archived, or not loaded yet). */
  protected readonly scopes = computed(() => {
    const active = this.projects
      .active()
      .map((project) => ({ slug: project.slug, name: project.displayName }));
    const current = this.request()?.project;
    return current == null || active.some((project) => project.slug === current)
      ? active
      : [...active, { slug: current, name: current }];
  });

  /** «Все проекты» (`''`) first, then every scope. */
  protected readonly scopeOptions = computed(() => {
    this.dictionary();
    return [
      {
        value: '',
        label: this.transloco.translate('analytics.scopeAll'),
        short: this.transloco.translate('ui.select.all'),
      },
      ...this.scopes().map((scope) => ({ value: scope.slug, label: scope.name })),
    ];
  });

  private readonly scopeName = computed(() => {
    this.dictionary();
    const slug = this.request()?.project ?? null;
    if (slug === null) {
      return this.transloco.translate('analytics.scopeAll');
    }
    return this.scopes().find((scope) => scope.slug === slug)?.name ?? slug;
  });

  protected readonly caption = computed(() => {
    this.dictionary();
    const range = this.request()?.range ?? DEFAULT_ANALYTICS_RANGE;
    const sprint = this.store.data()?.period.sprint ?? null;
    const head =
      range !== 'sprint'
        ? this.transloco.translate(`analytics.caption.${range}`)
        : sprint === null
          ? this.transloco.translate('analytics.caption.sprintNone')
          : this.transloco.translate('analytics.caption.sprint', { n: sprint.number });
    return `${head} · ${this.scopeName()}`;
  });

  protected readonly shown = computed(() => {
    this.dictionary();
    const range = this.request()?.range ?? DEFAULT_ANALYTICS_RANGE;
    return this.transloco.translate('analytics.shown', {
      scope: this.scopeName(),
      range: this.transloco.translate(`analytics.range.${range}`),
    });
  });

  protected readonly tables = computed(
    () => new Set<AnalyticsSection>(this.memory.state().tables.filter(isAnalyticsSection)),
  );

  /** «Влито» lands when the merged count is new for this scope and range since it was last shown here. */
  protected readonly isStamping = signal(false);

  constructor() {
    effect(() => {
      const request = this.request();
      if (request === null) {
        untracked(() => this.restoreChoice());
        return;
      }
      untracked(() => {
        this.memory.setChoice(request.project, request.range);
        void this.store.load(request);
      });
    });

    effect(() => {
      const data = this.store.data();
      const request = this.store.request();
      if (data === null || request === null) {
        return;
      }
      untracked(() => {
        const key = analyticsSeenKeyOf(request);
        const merged = data.kpis.merged.value;
        this.isStamping.set(isMergedNews(this.memory.mergedSeen(key), merged));
        if (merged !== null) {
          this.memory.markMergedSeen(key, merged);
        }
      });
    });
  }

  protected onScopeChange(value: string): void {
    const project = value === '' ? null : value;
    const range = this.request()?.range ?? DEFAULT_ANALYTICS_RANGE;
    this.go(analyticsRequestOf(project, range));
  }

  /** «По проектам» picked a project: the same range, narrowed to it. */
  protected onProjectPicked(project: string): void {
    this.go(analyticsRequestOf(project, this.request()?.range ?? DEFAULT_ANALYTICS_RANGE));
  }

  protected onRangeChange(range: AnalyticsRange): void {
    this.go(analyticsRequestOf(this.request()?.project ?? null, range));
  }

  protected toggleTable(section: AnalyticsSection): void {
    const tables = new Set(this.tables());
    if (tables.has(section)) {
      tables.delete(section);
    } else {
      tables.add(section);
    }
    this.memory.setTables([...tables]);
  }

  protected retry(): void {
    void this.store.refresh();
  }

  /** The URL said nothing: open with the device's last choice, in place, so Back does not bounce here. */
  private restoreChoice(): void {
    const remembered = this.memory.state();
    const request = analyticsRequestOf(remembered.project, remembered.range);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: analyticsQueryParamsOf(request),
      replaceUrl: true,
    });
  }

  private go(request: AnalyticsRequest): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: analyticsQueryParamsOf(request) });
  }
}
