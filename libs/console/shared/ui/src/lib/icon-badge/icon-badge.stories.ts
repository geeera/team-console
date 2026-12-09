import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight } from '../../../.storybook/stories';
import { IconBadge } from './icon-badge';

const meta: Meta<IconBadge> = {
  title: 'Kit/IconBadge',
  component: IconBadge,
  decorators: [moduleMetadata({ imports: [IconBadge, TranslocoPipe] })],
  argTypes: {
    icon: { control: 'select', options: ['lock', 'check', 'clock', 'alert', 'offline'] },
    tone: { control: 'inline-radio', options: ['neutral', 'accent', 'success', 'warning', 'danger'] },
    size: { control: 'inline-radio', options: ['md', 'sm'] },
  },
  args: { icon: 'check', tone: 'success', size: 'md' },
  render: (args) => ({
    props: args,
    template: `<tc-icon-badge [icon]="icon" [tone]="tone" [size]="size" />`,
  }),
};

export default meta;
type Story = StoryObj<IconBadge>;

/** #1145 S7: one size, one corner, five tones. */
const tones = `
  <div style="display: flex; gap: var(--space-3); align-items: center">
    <tc-icon-badge icon="clock" />
    <tc-icon-badge icon="check" tone="accent" />
    <tc-icon-badge icon="check" tone="success" />
    <tc-icon-badge icon="alert" tone="warning" />
    <tc-icon-badge icon="offline" tone="danger" />
  </div>
`;

/** The small badge in a meta line, as on a private repository's row: the line keeps its height. */
const inLine = `
  <p style="margin: 0; font-size: var(--fs-xs); line-height: var(--lh-snug); color: var(--text-2)">
    geeera · <tc-icon-badge icon="lock" size="sm" [label]="'stories.seal.label' | transloco" />
  </p>
`;

export const Playground: Story = {};
export const Tones: Story = { render: () => ({ template: tones }) };
export const TonesDark: Story = { ...darkTheme, render: () => ({ template: tones }) };
export const TonesPultDay: Story = { ...pultDay, render: () => ({ template: tones }) };
export const TonesPultNight: Story = { ...pultNight, render: () => ({ template: tones }) };
export const InALine: Story = { render: () => ({ template: inLine }) };
export const InALinePhone: Story = { ...phoneViewport, render: () => ({ template: inLine }) };
