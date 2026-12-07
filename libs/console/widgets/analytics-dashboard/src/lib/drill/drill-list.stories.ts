import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { provideRouter } from '@angular/router';
import {
  ANALYTICS_TOP_ROWS,
  analyticsFixture,
  analyticsJobRow,
  type AnalyticsDrillStatus,
} from '@console/entities/analytics';
import { TranslocoService } from '@console/shared/i18n';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { AnalyticsFormat } from '../analytics-format';
import { AnalyticsDrillList } from './drill-list';
import { drillRowsOf } from './drill-rows';

// The drill-down's list (#783 S4) in each state, as the Mac panel and the phone sheet both show it. The rows are the
// fixture's five dearest PRs (with a run link where the run view shows their run); `member` drops their money as the
// Worker does; `jobs` is the queue's drill-down (#1228).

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
  readonly isJobs = input(false);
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
    const source = this.isJobs()
      ? [
          analyticsJobRow(),
          analyticsJobRow({
            key: '',
            title: '',
            itemNumber: null,
            prNumber: null,
            itemKind: null,
            run: null,
            job: {
              id: '01JB0000000000000000000002',
              role: 'orchestrator',
              state: 'running',
              queueMinutes: 0.4,
              runMinutes: null,
            },
          }),
        ]
      : ANALYTICS_TOP_ROWS;
    const rows = this.isEmpty() ? [] : source.map((row) => (this.isMember() ? { ...row, cost: null } : row));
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
export const Jobs: Story = { args: { isJobs: true } };
export const JobsMember: Story = { args: { isJobs: true, isMember: true } };
export const Empty: Story = { args: { isEmpty: true } };
export const Loading: Story = { args: { status: 'loading' } };
export const Failed: Story = { args: { status: 'error' } };
