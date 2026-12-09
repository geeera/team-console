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
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import {
  AnalyticsDrillStore,
  hasConsoleTracker,
  isAnalyticsEmpty,
  kpiSliceOf,
  kpiTilesOf,
  type KpiId,
  type AnalyticsFailure,
  type AnalyticsSlice,
  type AnalyticsStatus,
} from '@console/entities/analytics';
import { TranslocoService } from '@console/shared/i18n';
import {
  Button,
  type DialogRef,
  Icon,
  IconButton,
  isPhoneSignal,
  Sheet,
  StateBlock,
} from '@console/shared/ui';
import type { AnalyticsDto } from '@shared/contracts';
import { AnalyticsFormat } from './analytics-format';
import { CapacityCard } from './cards/capacity-card';
import { DeliveryCard } from './cards/delivery-card';
import { QualityCard } from './cards/quality-card';
import { SpendCard } from './cards/spend-card';
import { AnalyticsDrillList } from './drill/drill-list';
import { drillNoteOf, drillRowsOf, drillTitleOf } from './drill/drill-rows';
import { AnalyticsDrillSheet, type AnalyticsDrillSheetData, type DrillView } from './drill/drill-sheet';
import { AnalyticsMonitor } from './monitor/analytics-monitor';

/** The sections whose charts have a «Таблицей» twin. */
export const ANALYTICS_SECTIONS = ['delivery', 'quality', 'spend', 'capacity'] as const;
export type AnalyticsSection = (typeof ANALYTICS_SECTIONS)[number];
export const isAnalyticsSection = (value: string): value is AnalyticsSection =>
  (ANALYTICS_SECTIONS as readonly string[]).includes(value);

const FAILURE_KEYS: Readonly<Partial<Record<AnalyticsFailure, string>>> = {
  offline: 'analytics.error.offline',
  timeout: 'analytics.error.offline',
  'not-found': 'analytics.error.notFound',
  forbidden: 'analytics.error.forbidden',
};

/**
 * The analytics dashboard (#783 S3, S4) under the page's header: the «Пульт» monitor and the Поставка, Качество,
 * Расходы and Мощности cards, or the state that stands in for them (loading skeleton, nothing counted yet, a failed
 * first read). A failed refresh keeps the last numbers with «Не удалось обновить · Повторить».
 *
 * A bar, point or row opens the rows behind it (`GET …/analytics/items`): a panel on the right on a Mac, a sheet on the
 * phone. Focus goes to Close; Esc or Close puts it back on the mark that opened it. A new scope or range closes it.
 */
@Component({
  selector: 'tc-analytics-dashboard',
  imports: [
    AnalyticsDrillList,
    AnalyticsMonitor,
    Button,
    CapacityCard,
    DeliveryCard,
    Icon,
    IconButton,
    QualityCard,
    RouterLink,
    SpendCard,
    StateBlock,
  ],
  templateUrl: './analytics-dashboard.html',
  styleUrl: './analytics-dashboard.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [AnalyticsDrillStore],
  host: { class: 'tc-night', '(keydown.escape)': 'onEscape($event)' },
})
export class AnalyticsDashboard {
  private readonly transloco = inject(TranslocoService);
  /** Follows the active language once its catalogue has loaded, not merely when it changes. */
  private readonly dictionary = toSignal(this.transloco.selectTranslation());

  readonly status = input.required<AnalyticsStatus>();
  readonly data = input<AnalyticsDto | null>(null);
  readonly failure = input<AnalyticsFailure | null>(null);
  readonly readAt = input<Date | null>(null);
  /** «За 30 дней · Все проекты»: the page knows the scope's name. */
  readonly caption = input('');
  readonly tables = input<ReadonlySet<AnalyticsSection>>(new Set());
  readonly isStamping = input(false);
  readonly retried = output();
  readonly tableToggled = output<AnalyticsSection>();
  /** A project picked in «По проектам»: the page narrows the scope to it. */
  readonly projectPicked = output<string>();

  protected readonly isPhone = isPhoneSignal();
  private readonly drill = inject(AnalyticsDrillStore);
  private readonly sheet = inject(Sheet);
  private readonly injector = inject(Injector);
  private readonly drillClose = viewChild('drillClose', { read: ElementRef<HTMLButtonElement> });
  private sheetRef: DialogRef<unknown> | null = null;
  /** The mark that opened the drill-down, to give focus back to. */
  private trigger: HTMLElement | SVGElement | null = null;

  protected readonly format = computed(() => {
    this.dictionary();
    return new AnalyticsFormat(
      (key, params) => this.transloco.translate(key, params),
      this.transloco.getActiveLang(),
      this.data()?.timezone ?? 'UTC',
    );
  });

  protected readonly isEmpty = computed(() => {
    const data = this.data();
    return data !== null && isAnalyticsEmpty(data);
  });
  protected readonly tiles = computed(() => {
    const data = this.data();
    return data === null ? [] : kpiTilesOf(data);
  });
  protected readonly hasTracker = computed(() => {
    const data = this.data();
    return data === null || hasConsoleTracker(data);
  });

  protected readonly failureText = computed(() => {
    const key = FAILURE_KEYS[this.failure() ?? 'error'];
    return key === undefined ? '' : this.format().translate(key);
  });

  protected readonly staleText = computed(() => {
    const readAt = this.readAt();
    return readAt === null
      ? ''
      : this.format().translate('analytics.error.body', { time: this.format().time(readAt) });
  });

  protected readonly drillView = computed((): DrillView | null => {
    const slice = this.drill.slice();
    const data = this.data();
    if (slice === null || data === null) {
      return null;
    }
    const format = this.format();
    const rows = drillRowsOf(this.drill.rows(), data, format);
    const hasMore = this.drill.next() !== null;
    const status = this.drill.status();
    return {
      title: drillTitleOf(slice, data, format),
      sub:
        status === 'ready'
          ? format.translate(hasMore ? 'analytics.drill.shownMore' : 'analytics.drill.shown', {
              n: format.number(rows.length),
            })
          : '',
      status,
      rows,
      hasMore,
      isLoadingMore: this.drill.isLoadingMore(),
      moreFailed: status === 'ready' && this.drill.failure() !== null,
      note:
        status === 'ready'
          ? drillNoteOf(slice, data, format, {
              truncated: this.drill.truncated(),
              hasMore,
              shown: rows.length,
            })
          : '',
    };
  });
  /** The Mac's panel; the phone shows the same view in a sheet. */
  protected readonly panel = computed(() => (this.isPhone() ? null : this.drillView()));

  constructor() {
    // Rows of another scope or range must not stay open over the new numbers.
    effect(() => {
      this.data();
      untracked(() => {
        if (this.drill.slice() !== null) {
          this.closeDrill(false);
        }
      });
    });
    inject(DestroyRef).onDestroy(() => this.sheetRef?.close());
  }

  protected openDrill(slice: AnalyticsSlice): void {
    const data = this.data();
    if (data === null) {
      return;
    }
    const active = document.activeElement;
    this.trigger = active instanceof HTMLElement || active instanceof SVGElement ? active : null;
    // Before the new slice: the old sheet's close clears the drill, and must not clear the one opened next (#1221).
    this.dropSheet();
    void this.drill.open({ project: data.scope.project, range: data.range }, slice);
    if (this.isPhone()) {
      this.openSheet();
      return;
    }
    afterNextRender(() => this.drillClose()?.nativeElement.focus(), { injector: this.injector });
  }

  protected openKpi(id: KpiId): void {
    this.openDrill(kpiSliceOf(id));
  }

  protected closeDrill(restoreFocus = true): void {
    this.drill.close();
    this.sheetRef?.close();
    const trigger = this.trigger;
    this.trigger = null;
    if (restoreFocus && trigger !== null && trigger.isConnected) {
      trigger.focus();
    }
  }

  protected moreRows(): void {
    void this.drill.more();
  }

  protected retryRows(): void {
    void this.drill.retry();
  }

  protected onEscape(event: Event): void {
    if (this.panel() === null) {
      return;
    }
    // The page behind may close a pane of its own on Escape; the open panel goes first.
    event.preventDefault();
    event.stopPropagation();
    this.closeDrill();
  }

  /** Closes the sheet without letting its `closed` clear the drill. */
  private dropSheet(): void {
    const ref = this.sheetRef;
    this.sheetRef = null;
    ref?.close();
  }

  private openSheet(): void {
    const view = this.drillView;
    const data: AnalyticsDrillSheetData = {
      view,
      format: this.format,
      more: () => this.moreRows(),
      retry: () => this.retryRows(),
    };
    // The sheet itself puts focus back on the mark it was opened from.
    this.trigger = null;
    const ref = this.sheet.open(AnalyticsDrillSheet, {
      title: view()?.title ?? '',
      subtitle: computed(() => view()?.sub ?? ''),
      data,
      autoFocus: '.tc-sheet__close',
    });
    this.sheetRef = ref;
    ref.closed.subscribe(() => {
      if (this.sheetRef === ref) {
        this.sheetRef = null;
        this.drill.close();
      }
    });
  }

  protected isTable(section: AnalyticsSection): boolean {
    return this.tables().has(section);
  }
}
