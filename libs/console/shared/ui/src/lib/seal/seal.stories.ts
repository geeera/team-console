import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Monitor } from '../monitor/monitor';
import { Seal } from './seal';

const meta: Meta<Seal> = {
  title: 'Kit/Seal',
  component: Seal,
  decorators: [moduleMetadata({ imports: [Seal, Monitor, TranslocoPipe] })],
  argTypes: {
    icon: { control: 'select', options: ['lock', 'check', 'clock'] },
    tone: { control: 'inline-radio', options: ['wax', 'ink'] },
    ink: { control: 'inline-radio', options: ['success', 'warning', 'danger', 'neutral'] },
  },
  args: { icon: 'lock', tone: 'wax', ink: 'success' },
  render: (args) => ({
    props: args,
    template: `<tc-seal [icon]="icon" [tone]="tone" [ink]="ink" [label]="'stories.seal.label' | transloco" />`,
  }),
};

export default meta;
type Story = StoryObj<Seal>;

export const Playground: Story = {};
/** Beside a name, as on a repository row (#348). */
export const BesideAName: Story = {
  render: () => ({
    template: `
      <span style="display: inline-flex; align-items: center; gap: var(--space-2)">
        geeera/fieldnote
        <tc-seal icon="lock" [label]="'stories.seal.label' | transloco" />
      </span>
    `,
  }),
};
export const Dark: Story = { ...darkTheme };
export const Phone: Story = { ...phoneViewport };
export const PultDay: Story = { ...pultDay };
export const PultNight: Story = { ...pultNight };

/**
 * #1181: the ink stamp of a verdict row and of an answered question, on the page and on a monitor. It glows only on a
 * dark surface: in the dark scheme and on the monitor, which is ink in every scheme.
 */
const ink = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); max-width: var(--pane-w)">
    <span style="display: inline-flex; align-items: center; gap: var(--space-3)">
      QA <tc-seal tone="ink" [label]="'stories.seal.approved' | transloco" />
    </span>
    <span style="display: inline-flex; align-items: center; gap: var(--space-3)">
      #13 <tc-seal tone="ink" icon="check" [label]="'stories.seal.accepted' | transloco" />
    </span>
    <section tc-monitor>
      <span style="display: inline-flex; align-items: center; gap: var(--space-3)">
        QA <tc-seal tone="ink" [label]="'stories.seal.approved' | transloco" />
      </span>
    </section>
  </div>
`;

const inkRender = () => ({ template: ink });
export const Ink: Story = { render: inkRender };
export const InkDark: Story = { ...darkTheme, render: inkRender };
export const InkPultDay: Story = { ...pultDay, render: inkRender };
export const InkPultNight: Story = { ...pultNight, render: inkRender };
/** No press: the stamp is simply there, glow included. */
export const InkReducedMotion: Story = {
  globals: { ...pultNight.globals, ...reducedMotion.globals },
  render: inkRender,
};
export const InkPhone: Story = { ...phoneViewport, render: inkRender };

/**
 * #1252: an ink stamp in each state's colour — the `ink` hook reads the state text tokens, so every pair keeps the
 * kit's contrast and follows the «Пульт» remap. The word still says the verdict; colour only repeats it.
 */
const inks = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); max-width: var(--pane-w)">
    <span style="display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--space-3)">
      <tc-seal tone="ink" [label]="'stories.seal.approved' | transloco" />
      <tc-seal tone="ink" ink="warning" [label]="'stories.seal.rework' | transloco" />
      <tc-seal tone="ink" ink="danger" [label]="'stories.seal.rejected' | transloco" />
      <tc-seal tone="ink" ink="neutral" [label]="'stories.seal.unjudged' | transloco" />
    </span>
    <section tc-monitor>
      <span style="display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--space-3)">
        <tc-seal tone="ink" [label]="'stories.seal.approved' | transloco" />
        <tc-seal tone="ink" ink="warning" [label]="'stories.seal.rework' | transloco" />
        <tc-seal tone="ink" ink="danger" [label]="'stories.seal.rejected' | transloco" />
        <tc-seal tone="ink" ink="neutral" [label]="'stories.seal.unjudged' | transloco" />
      </span>
    </section>
  </div>
`;

const inkColoursRender = () => ({ template: inks });
export const InkColours: Story = { render: inkColoursRender };
export const InkColoursDark: Story = { ...darkTheme, render: inkColoursRender };
export const InkColoursPultDay: Story = { ...pultDay, render: inkColoursRender };
export const InkColoursPultNight: Story = { ...pultNight, render: inkColoursRender };
