import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, reducedMotion } from '../../../.storybook/stories';
import { Meter } from './meter';

// The meter never stands alone: the text beside it carries the number.
const states = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3)">
    @for (row of [[0, 8], [3, 8], [8, 8], [0, 0]]; track $index) {
      <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-1)">
        <span style="font-size: var(--fs-xs); color: var(--text-2)">
          {{ 'stories.meter.done' | transloco: { done: row[0], total: row[1] } }}
        </span>
        <tc-meter [value]="row[0]" [max]="row[1]" />
      </div>
    }
  </div>
`;

const meta: Meta<Meter> = {
  title: 'Kit/Meter',
  component: Meter,
  decorators: [moduleMetadata({ imports: [Meter, TranslocoPipe] })],
  args: { value: 3, max: 8 },
  render: (args) => ({
    props: args,
    template: `<tc-meter [value]="value" [max]="max" />`,
  }),
};

export default meta;
type Story = StoryObj<Meter>;

export const Playground: Story = {};
/** First show (#359): the fill grows from the start edge; neighbours start one `--stagger` step apart through `--i`. */
export const Appear: Story = {
  render: () => ({
    template: `
      <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3)">
        @for (i of [0, 1, 2]; track i) {
          <tc-meter appear [value]="5" [max]="8" [style.--i]="i" />
        }
      </div>
    `,
  }),
};
export const AppearReducedMotion: Story = {
  ...reducedMotion,
  render: () => ({ template: `<tc-meter appear [value]="5" [max]="8" />` }),
};
/** #943: the start edge is `inline-start`, so under RTL the fill grows from the right and its transform-origin follows. */
export const AppearRtl: Story = {
  render: () => ({
    template: `
      <div dir="rtl" style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3)">
        @for (i of [0, 1, 2]; track i) {
          <tc-meter appear [value]="5" [max]="8" [style.--i]="i" />
        }
      </div>
    `,
  }),
};
/** #1324: `lg` is the thick runway a hero figure stands on («До цели»); `md` stays the row meter. */
export const Sizes: Story = {
  render: () => ({
    template: `
      <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3)">
        <tc-meter [value]="12" [max]="20" />
        <tc-meter size="lg" [value]="12" [max]="20" />
      </div>
    `,
  }),
};
const tones = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3)">
    <tc-meter [value]="40" [max]="100" />
    <tc-meter tone="warning" [value]="82" [max]="100" />
    <tc-meter tone="danger" [value]="100" [max]="100" />
  </div>
`;
/** #1326: `warning` near a limit, `danger` at it; the words beside the meter say the same. */
export const Tones: Story = { render: () => ({ template: tones }) };
export const TonesDark: Story = { ...darkTheme, render: () => ({ template: tones }) };
export const States: Story = { render: () => ({ template: states }) };
export const Dark: Story = { ...darkTheme, render: () => ({ template: states }) };
export const Phone: Story = { ...phoneViewport, render: () => ({ template: states }) };
