import { provideRouter } from '@angular/router';
import { analyticsFixture, type AnalyticsFixtureVariant } from '@console/entities/analytics';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { AnalyticsDashboard, type AnalyticsSection } from './analytics-dashboard';

// The analytics dashboard's states (#783 S3, S4, UX spec §3 «States») over the fixture answers: no request leaves
// Storybook. The page's header (scope and range) is the page's; these show what sits under it.

// The kit Storybook's toolbar globals (`.storybook/stories.ts`); repeated here rather than imported across projects.
const phone = { globals: { viewport: { value: 'iphone', isRotated: false } } } satisfies Partial<Story>;
const dark = { globals: { theme: 'dark' } } satisfies Partial<Story>;
const reduced = { globals: { motion: 'reduce' } } satisfies Partial<Story>;

type Story = StoryObj<AnalyticsDashboard>;

const meta: Meta<AnalyticsDashboard> = {
  title: 'Widgets/Analytics dashboard',
  component: AnalyticsDashboard,
  decorators: [applicationConfig({ providers: [provideRouter([])] })],
  parameters: { layout: 'fullscreen' },
  args: {
    status: 'ready',
    data: analyticsFixture(),
    failure: null,
    readAt: new Date('2026-12-03T12:11:00.000Z'),
    caption: 'За 30 дней · Все проекты',
    tables: new Set<AnalyticsSection>(),
    isStamping: true,
  },
};
export default meta;

const ready = (variant: AnalyticsFixtureVariant, caption = 'За 30 дней · Все проекты'): Story => ({
  args: { data: analyticsFixture(variant), caption },
});

export const Owner: Story = {};
export const OwnerDark: Story = { ...dark };
export const OwnerReducedMotion: Story = { ...reduced };
export const Project: Story = ready('project', 'За 30 дней · Team Console');
export const NinetyDays: Story = ready('ninety-days', 'За 90 дней · Все проекты');
export const Member: Story = ready('member');
export const GithubTracker: Story = ready('github-project', 'За 30 дней · Ledger');
export const ShortHistory: Story = ready('short-history');
export const Empty: Story = ready('empty');
export const PartialCost: Story = ready('partial-cost');
export const UnknownCost: Story = ready('unknown-cost');
export const SharedSpendOnly: Story = ready('shared-only');
export const Loading: Story = { args: { status: 'loading', data: null } };
export const SectionError: Story = { args: { failure: 'offline' } };
export const PageError: Story = { args: { status: 'error', data: null, failure: 'offline' } };
export const Tables: Story = {
  args: { tables: new Set<AnalyticsSection>(['delivery', 'quality', 'spend', 'capacity']) },
};
export const MemberDark: Story = { ...ready('member'), ...dark };
export const Phone: Story = { ...phone };
export const PhoneDark: Story = { ...phone, ...dark };
export const PhoneTables: Story = {
  ...phone,
  args: { tables: new Set<AnalyticsSection>(['delivery', 'capacity']) },
};
export const PhoneMember: Story = { ...phone, ...ready('member') };
