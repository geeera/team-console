import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { provideRouter } from '@angular/router';
import { ANALYTICS_TOP_ROWS, analyticsFixture, type AnalyticsDrillStatus } from '@console/entities/analytics';
import { TranslocoService } from '@console/shared/i18n';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { AnalyticsFormat } from '../analytics-format';
import { AnalyticsDrillList } from './drill-list';
import { drillRowsOf } from './drill-rows';

// The drill-down's list (#783 S4) in each state, as the Mac panel and the phone sheet both show it. The rows are the
// fixture's five dearest PRs; `member` drops their money as the Worker does.

@Component({
  selector: 'tc-drill-list-story',
  imports: [AnalyticsDrillList],
  template: `
    <div
      class="tc-night"
      style="max-inline-size: calc(var(--space-16) * 6.5); padding: var(--space-5); background: var(--night-surface)"
    >
      <tc-analytics-drill-list
        [format]="format()"
        [status]="status()"
        [rows]="rows()"
        [hasMore]="hasMore()"
        [isLoadingMore]="isLoadingMore()"
        [moreFailed]="moreFailed()"
      />
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class DrillListStory {
  private readonly transloco = inject(TranslocoService);
  private readonly dictionary = toSignal(this.transloco.selectTranslation());

  readonly status = input<AnalyticsDrillStatus>('ready');
  readonly isMember = input(false);
  readonly isEmpty = input(false);
  readonly hasMore = input(false);
  readonly isLoadingMore = input(false);
  readonly moreFailed = input(false);

  protected readonly format = computed(() => {
    this.dictionary();
    return new AnalyticsFormat(
      (key, params) => this.transloco.translate(key, params),
      this.transloco.getActiveLang(),
      'Europe/Moscow',
    );
  });
  protected readonly rows = computed(() => {
    const rows = this.isEmpty()
      ? []
      : ANALYTICS_TOP_ROWS.map((row) => (this.isMember() ? { ...row, cost: null } : row));
    return drillRowsOf(rows, analyticsFixture(), this.format());
  });
}

type Story = StoryObj<DrillListStory>;

const meta: Meta<DrillListStory> = {
  title: 'Widgets/Analytics drill-down',
  component: DrillListStory,
  decorators: [applicationConfig({ providers: [provideRouter([])] })],
};
export default meta;

export const Rows: Story = {};
export const WithMore: Story = { args: { hasMore: true } };
export const LoadingMore: Story = { args: { hasMore: true, isLoadingMore: true } };
export const MoreFailed: Story = { args: { hasMore: true, moreFailed: true } };
export const Member: Story = { args: { isMember: true } };
export const Empty: Story = { args: { isEmpty: true } };
export const Loading: Story = { args: { status: 'loading' } };
export const Failed: Story = { args: { status: 'error' } };
