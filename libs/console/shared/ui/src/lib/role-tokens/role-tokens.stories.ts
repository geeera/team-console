import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, reducedMotion } from '../../../.storybook/stories';
import { TeamGlyph } from '../team-glyph/team-glyph';

const FAMILIES = [
  ['intake', 'you', 'pm', 'analyst'],
  ['plan', 'queue', 'orchestrator', 'architect', 'ux-designer'],
  ['build', 'developers', 'ui-designer'],
  ['check', 'qa', 'review'],
  ['guard', 'security'],
  ['ship', 'merge', 'devops', 'scribe'],
] as const;

const swatch = (token: string): string => `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; gap: var(--space-1)">
    <span style="width: var(--space-8); height: var(--space-8); border-radius: var(--r-sm); background: var(${token}); border: 1px solid var(--border-strong)"></span>
    <code style="font-size: var(--fs-xs)">${token}</code>
  </div>
`;

/** The hues as text on the theme's three surfaces, with the glyph of each stage and helper role: how a node label reads. */
const roles = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4)">
    ${['--surface', '--surface-2', '--bg-sunken']
      .map(
        (surface) => `
      <div style="display: flex; flex-wrap: wrap; gap: var(--space-4); padding: var(--space-4); background: var(${surface}); border: 1px solid var(--border); border-radius: var(--r-md)">
        ${FAMILIES.map(
          ([family, ...glyphs]) => `
          <span style="display: inline-flex; align-items: center; gap: var(--space-2); color: var(--role-${family}); font-weight: 600">
            ${glyphs.map((glyph) => `<tc-team-glyph name="${glyph}" />`).join('')}
            --role-${family}
          </span>`,
        ).join('')}
      </div>`,
      )
      .join('')}
  </div>
`;

/** `tc-night`: the same markup as above, remapped; the canvas of the team graph, #780 and #783. */
const night = `
  <div class="tc-night" style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); padding: var(--space-5); border: 1px solid var(--night-border); border-radius: var(--r-md)">
    <div style="display: flex; flex-wrap: wrap; gap: var(--space-4)">
      ${[
        '--night-bg',
        '--night-surface',
        '--night-border',
        '--night-border-strong',
        '--night-text',
        '--night-text-2',
      ]
        .map(swatch)
        .join('')}
    </div>
    <div style="display: flex; flex-wrap: wrap; gap: var(--space-3)">
      ${FAMILIES.map(
        ([family, glyph]) => `
        <span style="display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-md); color: var(--role-${family})">
          <tc-team-glyph name="${glyph}" /> --night-${family}
        </span>`,
      ).join('')}
    </div>
    <p style="margin: 0; color: var(--text-2)">--text-2 on --surface</p>
  </div>
`;

const meta: Meta = {
  title: 'Kit/Role and night tokens',
  decorators: [moduleMetadata({ imports: [TeamGlyph] })],
  render: () => ({ template: `${roles}<div style="height: var(--space-6)"></div>${night}` }),
};

export default meta;
type Story = StoryObj;

export const Palettes: Story = {};
export const Dark: Story = { ...darkTheme };
export const ReducedMotion: Story = { ...reducedMotion };
export const Phone: Story = { ...phoneViewport };
