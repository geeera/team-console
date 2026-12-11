import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AnalyticsApi } from '@console/entities/analytics';
import { LimitsFormat } from '@console/entities/runner-limits';
import { localUsdOf } from '@console/shared/i18n';
import { Button, Icon } from '@console/shared/ui';
import type { AnalyticsDto, AnalyticsRowDto } from '@shared/contracts';

/** Rows the panel lists out of analytics' own top items. */
export const LIMITS_TOP_ROWS = 5;

export interface LimitsTopRow {
  readonly row: AnalyticsRowDto;
  /** A subscription project's money is the CLI's API-equivalent: «по ценам API». */
  readonly isApiEstimate: boolean;
}

/** The first rows of analytics' `topItems` with the pricing label their project's access source calls for. */
export function limitsTopRowsOf(analytics: AnalyticsDto): readonly LimitsTopRow[] {
  const subscription = new Set(
    analytics.projects
      .filter((project) => project.accessSource === 'subscription')
      .map((project) => project.slug),
  );
  return (analytics.cost?.topItems ?? [])
    .slice(0, LIMITS_TOP_ROWS)
    .map((row) => ({ row, isApiEstimate: subscription.has(row.project) }));
}

type TopState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly rows: readonly LimitsTopRow[] }
  | { readonly kind: 'error' };

/**
 * «Самые дорогие за неделю» (#1326 UX §9): no second computation — one read of analytics over 7 days, every project,
 * its top items as they are. The block fails alone, with its own «Повторить».
 */
@Component({
  selector: 'tc-limits-top',
  imports: [Button, Icon, RouterLink],
  templateUrl: './limits-top.html',
  styleUrl: './limits-top.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LimitsTop implements OnInit {
  private readonly api = inject(AnalyticsApi);
  protected readonly words = inject(LimitsFormat).words;
  protected readonly state = signal<TopState>({ kind: 'loading' });
  protected readonly rows = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.rows : [];
  });

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.state.set({ kind: 'loading' });
    const result = await this.api.get({ project: null, range: '7d' });
    this.state.set(result.ok ? { kind: 'ready', rows: limitsTopRowsOf(result.value) } : { kind: 'error' });
  }

  protected usd(value: number | null): string {
    return value === null ? '—' : localUsdOf(Math.round(value * 100) / 100, this.words().lang);
  }
}
