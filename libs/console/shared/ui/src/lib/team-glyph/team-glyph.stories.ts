import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, reducedMotion } from '../../../.storybook/stories';
import { TEAM_GLYPH_NAMES, TeamGlyph } from './team-glyph';

const cell = (name: (typeof TEAM_GLYPH_NAMES)[number], size: string): string => `
  <figure style="margin: 0; display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; gap: var(--space-2)">
    <tc-team-glyph name="${name}" size="${size}" label="${name}" hued />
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
  args: { name: 'qa', size: 'xl', hued: true },
  render: (args) => ({
    props: args,
    template: `<tc-team-glyph [name]="name" [size]="size" [hued]="hued" label="QA" />`,
  }),
};

export default meta;
type Story = StoryObj<TeamGlyph>;

export const Single: Story = {};
/**
 * Each glyph `hued`: the nine stages, then the six helper roles (#1259), each in its family's colour, the way the team
 * graph and the «Пульт» screens draw a role.
 */
export const AllStages: Story = { render: () => ({ template: sheet('xl') }) };
export const Small: Story = { render: () => ({ template: sheet('sm') }) };
export const Dark: Story = { ...AllStages, ...darkTheme };
export const ReducedMotion: Story = { ...AllStages, ...reducedMotion };
export const Phone: Story = { ...AllStages, ...phoneViewport };
