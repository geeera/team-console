import type { Meta, StoryObj } from '@storybook/angular';
import { AnalyticsProto, type ProtoDevice } from './analytics-proto';
import type { Scenario, Viewer } from './analytics.mock';
import type { RangeKey } from './analytics.model';

// #783 design prototype: the analytics dashboard of the metrics and UX spec on the issue, with the owner's answers of
// 2026-12-03 (Q1–Q9 as recommended; then «всё в одном стиле»: the whole page in the «Пульт» look of #781, in both
// themes). Every chart has a table twin and a drill-down. Mock data only; motion and language from the toolbar.

type Section = 'delivery' | 'spend' | 'quality' | 'capacity';

interface ProtoArgs {
  readonly scenario: Scenario;
  readonly device: ProtoDevice;
  readonly viewer: Viewer;
  readonly initialScope: string | null;
  readonly initialRange: RangeKey;
  readonly initialTables: readonly Section[];
  readonly initialPanel: 'lead' | 'spend' | null;
  readonly initialByProject: boolean;
  readonly animate: boolean;
}

const meta: Meta<ProtoArgs> = {
  title: 'Design/783 Analytics',
  component: AnalyticsProto,
  parameters: { layout: 'fullscreen' },
  render: (args) => ({
    props: args,
    template: `
      <div [style.box-sizing]="'border-box'"
           [style.width]="device === 'phone' ? '375px' : '1440px'"
           [style.min-height]="device === 'phone' ? '812px' : '900px'"
           [style.padding]="device === 'phone' ? '0' : '24px'"
           [style.position]="'relative'"
           [style.overflow]="'hidden'"
           [style.background]="'var(--night-bg)'">
        <tc-analytics-proto
          [scenario]="scenario"
          [device]="device"
          [viewer]="viewer"
          [initialScope]="initialScope"
          [initialRange]="initialRange"
          [initialTables]="initialTables"
          [initialPanel]="initialPanel"
          [initialByProject]="initialByProject"
          [animate]="animate" />
      </div>`,
  }),
  args: {
    scenario: 'ready',
    device: 'mac',
    viewer: 'owner',
    initialScope: null,
    initialRange: '30d',
    initialTables: [],
    initialPanel: null,
    initialByProject: false,
    animate: true,
  },
  argTypes: {
    scenario: { control: 'inline-radio', options: ['ready', 'loading', 'empty', 'short', 'section-error'] },
    device: { control: 'inline-radio', options: ['mac', 'phone'] },
    viewer: { control: 'inline-radio', options: ['owner', 'member'] },
    initialScope: { control: 'select', options: [null, 'team-console', 'atlas-web', 'ledger-api'] },
    initialRange: { control: 'inline-radio', options: ['7d', '30d', '90d', 'sprint'] },
    initialPanel: { control: 'inline-radio', options: [null, 'lead', 'spend'] },
  },
};
export default meta;

type Story = StoryObj<ProtoArgs>;

/** All projects, 30 days, the owner: the default view. */
export const MacAccount: Story = { name: 'Mac · все проекты' };

/** One project on the console tracker; the run is live there. */
export const MacProject: Story = { name: 'Mac · проект', args: { initialScope: 'team-console' } };

/** Spend split by project instead of by work family (account scope only). */
export const MacByProject: Story = { name: 'Mac · расходы по проектам', args: { initialByProject: true } };

/** 90 days: weekly buckets, the runner outage of mid-November shows in the queue. */
export const Mac90Days: Story = { name: 'Mac · 90 дней', args: { initialRange: '90d' } };

/** The current sprint, by day. */
export const MacSprint: Story = {
  name: 'Mac · спринт',
  args: { initialScope: 'team-console', initialRange: 'sprint' },
};

/** A bar clicked: the week's items with their stages, in the details panel. */
export const MacDrillDown: Story = { name: 'Mac · разбор недели', args: { initialPanel: 'lead' } };

/** Every chart as a table (the a11y alternative). */
export const MacTables: Story = {
  name: 'Mac · таблицами',
  args: { initialTables: ['delivery', 'spend', 'quality', 'capacity'], animate: false },
};

/** A project on the subscription: money is API-equivalent and says so. */
export const MacSubscription: Story = { name: 'Mac · подписка', args: { initialScope: 'atlas-web' } };

/** A project still on the GitHub tracker: delivery explains itself, the rest works. */
export const MacGithubTracker: Story = { name: 'Mac · трекер GitHub', args: { initialScope: 'ledger-api' } };

/** A member of the account: no money anywhere. */
export const MacMember: Story = { name: 'Mac · участник', args: { viewer: 'member' } };

export const MacLoading: Story = { name: 'Mac · загрузка', args: { scenario: 'loading' } };
export const MacEmpty: Story = { name: 'Mac · пусто', args: { scenario: 'empty' } };
export const MacShortHistory: Story = { name: 'Mac · мало истории', args: { scenario: 'short' } };
export const MacSectionError: Story = { name: 'Mac · ошибка раздела', args: { scenario: 'section-error' } };

export const PhoneAccount: Story = { name: 'iPhone · все проекты', args: { device: 'phone' } };
export const PhoneProject: Story = {
  name: 'iPhone · проект',
  args: { device: 'phone', initialScope: 'team-console' },
};
export const PhoneDrillDown: Story = {
  name: 'iPhone · разбор',
  args: { device: 'phone', initialPanel: 'spend' },
};
export const PhoneMember: Story = { name: 'iPhone · участник', args: { device: 'phone', viewer: 'member' } };
export const PhoneLoading: Story = {
  name: 'iPhone · загрузка',
  args: { device: 'phone', scenario: 'loading' },
};
export const PhoneEmpty: Story = { name: 'iPhone · пусто', args: { device: 'phone', scenario: 'empty' } };
