import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import {
  hasConsoleTracker,
  isAnalyticsEmpty,
  kpiTilesOf,
  type AnalyticsFailure,
  type AnalyticsStatus,
} from '@console/entities/analytics';
import { TranslocoService } from '@console/shared/i18n';
import { Button, Icon, isPhoneSignal, StateBlock } from '@console/shared/ui';
import type { AnalyticsDto } from '@shared/contracts';
import { AnalyticsFormat } from './analytics-format';
import { CapacityCard } from './cards/capacity-card';
import { DeliveryCard } from './cards/delivery-card';
import { QualityCard } from './cards/quality-card';
import { SpendCard } from './cards/spend-card';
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
 */
@Component({
  selector: 'tc-analytics-dashboard',
  imports: [
    AnalyticsMonitor,
    Button,
    CapacityCard,
    DeliveryCard,
    Icon,
    QualityCard,
    RouterLink,
    SpendCard,
    StateBlock,
  ],
  templateUrl: './analytics-dashboard.html',
  styleUrl: './analytics-dashboard.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-night' },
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

  protected isTable(section: AnalyticsSection): boolean {
    return this.tables().has(section);
  }
}
