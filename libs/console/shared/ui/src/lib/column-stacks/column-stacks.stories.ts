import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport } from '../../../.storybook/stories';
import { ColumnStacks } from './column-stacks';

/*
 * Cards of uneven height in a two-column grid (#1549, UX audit P3-13). With `tcColumnStacks` each column packs its
 * own cards, card i in column i mod 2, so the numbers read 1, 2, 3… in DOM and Tab order and no void opens under a
 * short card. «Без стопок» is the same grid without it: every row as tall as its tallest card. On the phone there is
 * one column and the directive leaves the grid alone.
 */
const heights = [6, 2, 3, 2, 5, 1, 2, 4];

const grid = (stacked: boolean): string => `
  <ul ${stacked ? 'tcColumnStacks' : ''}
    style="display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--card-min-w)), 1fr));
      align-items: start; gap: var(--gap-log); margin: 0; padding: var(--space-4); list-style: none">
    @for (height of heights; track $index) {
      <li>
        <button type="button"
          style="display: block; inline-size: 100%; block-size: calc(var(--space-8) * {{ height }});
            border: var(--border-w) solid var(--border); border-radius: var(--r-surface); background: var(--surface);
            color: var(--text); font: var(--type-card-title)">{{ $index + 1 }}</button>
      </li>
    }
  </ul>
`;

const meta: Meta<ColumnStacks> = {
  title: 'Kit/ColumnStacks',
  decorators: [moduleMetadata({ imports: [ColumnStacks] })],
  render: () => ({ template: grid(true), props: { heights } }),
  parameters: { layout: 'fullscreen' },
};

export default meta;
type Story = StoryObj<ColumnStacks>;

export const Stacked: Story = {};
export const WithoutStacks: Story = { render: () => ({ template: grid(false), props: { heights } }) };
export const Dark: Story = { ...darkTheme };
export const Phone: Story = { ...phoneViewport };
