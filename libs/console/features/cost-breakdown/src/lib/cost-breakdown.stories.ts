import { provideRouter } from '@angular/router';
import { ProjectCostApi, type ProjectCostResult } from '@console/entities/analytics';
import type { ProjectCostDto } from '@shared/contracts';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { Component, inject, input, type OnInit } from '@angular/core';
import { costFixture } from './cost.fixture';
import { CostBreakdown } from './cost-breakdown';
import { CostLoader } from './cost-loader';

@Component({
  selector: 'tc-cost-story',
  imports: [CostBreakdown],
  providers: [CostLoader],
  template: `<tc-cost-breakdown slug="acme" />`,
})
class CostStory implements OnInit {
  private readonly loader = inject(CostLoader);
  readonly isSprint = input(false);

  async ngOnInit(): Promise<void> {
    await this.loader.load(
      'acme',
      this.isSprint() ? { kind: 'sprint', sprint: 3 } : { kind: 'item', item: 7 },
    );
  }
}

/** The api answers `cost`; `null` fails, and `'pending'` never answers. */
const answering = (cost: ProjectCostDto | null | 'pending') =>
  applicationConfig({
    providers: [
      provideRouter([]),
      {
        provide: ProjectCostApi,
        useValue: {
          get: (): Promise<ProjectCostResult> =>
            cost === 'pending'
              ? new Promise(() => undefined)
              : Promise.resolve(cost === null ? { ok: false, failure: 'error' } : { ok: true, value: cost }),
        },
      },
    ],
  });

const meta: Meta = {
  title: 'Features/Cost breakdown',
  decorators: [moduleMetadata({ imports: [CostStory] })],
  render: (args) => ({ props: args, template: `<tc-cost-story [isSprint]="!!isSprint" />` }),
};

export default meta;
type Story = StoryObj;

export const Subscription: Story = { decorators: [answering(costFixture())] };
export const ApiKey: Story = { decorators: [answering(costFixture({ pricing: 'api' }, { limit: null }))] };
export const LimitUnknown: Story = {
  decorators: [answering(costFixture({}, { limit: [{ runner: null, share: null, unknown: 7 }] }))],
};
/** Two runners may be two subscriptions, so the breakdown lists each share. */
export const ManyRunners: Story = {
  decorators: [
    answering(
      costFixture(
        {},
        {
          limit: [
            { runner: 'studio-mac', share: 0.021, unknown: 0 },
            { runner: 'mini', share: 0.013, unknown: 1 },
          ],
        },
      ),
    ),
  ],
};
/** Lost jobs and an old runner: floors, a dash, and no token counts. */
export const PartlyUnknown: Story = {
  decorators: [
    answering(
      costFixture(
        { usd: 8.2, missing: 2 },
        {
          stages: [
            { stage: 'dev', usd: 7, jobs: 2, missing: 1 },
            { stage: 'qa', usd: 0, jobs: 1, missing: 1 },
            { stage: 'review', usd: 1.2, jobs: 1, missing: 0 },
          ],
          models: [{ model: 'claude-opus-5-5', usd: 8.2 }],
          unsplit: 2,
          tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
          tokensMissing: 4,
          limit: [{ runner: 'studio-mac', share: 0.034, unknown: 2 }],
        },
      ),
    ),
  ],
};
export const AllUnknown: Story = {
  decorators: [
    answering(
      costFixture(
        { usd: 0, jobs: 2, missing: 2 },
        {
          stages: [{ stage: 'dev', usd: 0, jobs: 2, missing: 2 }],
          models: [],
          tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
          tokensMissing: 2,
          limit: [{ runner: null, share: null, unknown: 2 }],
        },
      ),
    ),
  ],
};
export const Running: Story = { decorators: [answering(costFixture({ running: 1 }))] };
export const NoRunsYet: Story = { decorators: [answering(costFixture({ usd: 0, jobs: 0 }))] };
export const Loading: Story = { decorators: [answering('pending')] };
export const Failed: Story = { decorators: [answering(null)] };
export const Sprint: Story = {
  args: { isSprint: true },
  decorators: [
    answering(
      costFixture(
        { usd: 48.7, jobs: 31 },
        {
          sprint: {
            tasks: 5,
            top: [
              {
                number: 7,
                key: 'AC-7',
                title: 'Вход по ссылке из письма для приглашённых участников',
                usd: 21.4,
                missing: 0,
              },
              { number: 9, key: 'AC-9', title: 'Экспорт отчёта', usd: 12.05, missing: 1 },
              { number: 4, key: 'AC-4', title: 'Тёмная тема', usd: 6.3, missing: 0 },
            ],
          },
        },
      ),
    ),
  ],
};
