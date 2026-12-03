import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, reducedMotion } from '../../../.storybook/stories';
import { TEAM_GLYPH_NAMES, TeamGlyph } from './team-glyph';

/** Each stage in its family hue, the way the team graph colours a node. */
const HUE: Record<(typeof TEAM_GLYPH_NAMES)[number], string> = {
  you: 'intake',
  pm: 'intake',
  queue: 'plan',
  orchestrator: 'plan',
  developers: 'build',
  qa: 'check',
  review: 'check',
  security: 'guard',
  merge: 'ship',
};

const cell = (name: (typeof TEAM_GLYPH_NAMES)[number], size: string): string => `
  <figure style="margin: 0; display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; gap: var(--space-2); color: var(--role-${HUE[name]})">
    <tc-team-glyph name="${name}" size="${size}" label="${name}" />
    <figcaption style="color: var(--text-2); font-size: var(--fs-sm)">${name}</figcaption>
  </figure>
`;

const sheet = (size: string): string => `
  <div style="display: flex; flex-wrap: wrap; gap: var(--space-5)">
    ${TEAM_GLYPH_NAMES.map((name) => cell(name, size)).join('')}
  </div>
`;

const meta: Meta<TeamGlyph> = {
  title: 'Kit/TeamGlyph',
  component: TeamGlyph,
  decorators: [moduleMetadata({ imports: [TeamGlyph] })],
  argTypes: { name: { control: 'select', options: TEAM_GLYPH_NAMES } },
  args: { name: 'qa', size: 'xl' },
  render: (args) => ({
    props: args,
    template: `<span style="color: var(--role-check)"><tc-team-glyph [name]="name" [size]="size" label="QA" /></span>`,
  }),
};

export default meta;
type Story = StoryObj<TeamGlyph>;

export const Single: Story = {};
export const AllStages: Story = { render: () => ({ template: sheet('xl') }) };
export const Small: Story = { render: () => ({ template: sheet('sm') }) };
export const Dark: Story = { ...AllStages, ...darkTheme };
export const ReducedMotion: Story = { ...AllStages, ...reducedMotion };
export const Phone: Story = { ...AllStages, ...phoneViewport };
