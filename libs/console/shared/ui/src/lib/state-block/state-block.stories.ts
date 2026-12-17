import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, reducedMotion } from '../../../.storybook/stories';
import { Button } from '../button/button';
import { StateBlock } from './state-block';

const allKinds = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4)">
    <tc-state-block kind="empty" [title]="'stories.stateBlock.emptyTitle' | transloco" [description]="'stories.stateBlock.emptyDescription' | transloco" />
    <tc-state-block kind="error" [title]="'stories.stateBlock.errorTitle' | transloco" [description]="'stories.stateBlock.errorDescription' | transloco">
      <button tc-button tc-state-action variant="primary" type="button">{{ 'ui.error.retry' | transloco }}</button>
    </tc-state-block>
    <tc-state-block kind="loading" />
    <tc-state-block kind="empty" compact [title]="'stories.stateBlock.compactEmptyTitle' | transloco" />
    <tc-state-block kind="empty" compact icon="question" [title]="'stories.stateBlock.unavailableTitle' | transloco" [description]="'stories.stateBlock.unavailableDescription' | transloco" />
    <tc-state-block kind="loading" compact />
  </div>
`;

/** The Needs-you inbox with nothing waiting (#354): a sheet of paper, a green stamp, one serif line. */
const clearDesk = `
  <tc-state-block kind="empty" [stamp]="'stories.stateBlock.deskStamp' | transloco" [title]="'stories.stateBlock.deskTitle' | transloco" />
`;
/** The stamp pressed on, as when the last item has just been answered. */
const clearDeskPressed = `
  <tc-state-block kind="empty" pressed [stamp]="'stories.stateBlock.deskStamp' | transloco" [title]="'stories.stateBlock.deskTitle' | transloco" />
`;

/** A long job closed (#1327, the import done): the glyph in the «Пульт» seal ring, the next step under it. */
const sealed = `
  <tc-state-block kind="empty" sealed [title]="'stories.stateBlock.emptyTitle' | transloco" [description]="'stories.stateBlock.emptyDescription' | transloco">
    <button tc-button tc-state-action variant="primary" type="button">{{ 'ui.error.retry' | transloco }}</button>
  </tc-state-block>
`;

/**
 * The empty-state rule (#1423 O5): top-left in the column it replaces, why it is empty, one next action, and context
 * as wide as the column. Shown inside a bordered column so the alignment reads.
 */
const startEmpty = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-8); padding: var(--space-4); border: var(--border-w) dashed var(--border)">
    <tc-state-block kind="empty" start [title]="'stories.stateBlock.startTitle' | transloco" [description]="'stories.stateBlock.startDescription' | transloco">
      <a tc-button tc-state-action variant="primary" href="#">{{ 'stories.stateBlock.startAction' | transloco }}</a>
    </tc-state-block>
    <tc-state-block kind="empty" start icon="chat" [title]="'stories.stateBlock.startTitle' | transloco" [description]="'stories.stateBlock.startDescription' | transloco">
      <a tc-button tc-state-action href="#">{{ 'stories.stateBlock.startAction' | transloco }}</a>
      <p tc-state-context style="margin: 0; padding: var(--space-3); border: var(--border-w) solid var(--border); border-radius: var(--r-md)">{{ 'stories.stateBlock.startContext' | transloco }}</p>
    </tc-state-block>
  </div>
`;

const meta: Meta<StateBlock> = {
  title: 'Kit/State block',
  component: StateBlock,
  decorators: [moduleMetadata({ imports: [StateBlock, Button, TranslocoPipe] })],
  argTypes: { kind: { control: 'select', options: ['empty', 'error', 'loading'] } },
  args: { kind: 'empty', compact: false },
  render: (args) => ({
    props: args,
    template: `<tc-state-block [kind]="kind" [compact]="compact" />`,
  }),
};

export default meta;
type Story = StoryObj<StateBlock>;

export const Playground: Story = {};
export const Kinds: Story = { render: () => ({ template: allKinds }) };
export const Dark: Story = { ...darkTheme, render: () => ({ template: allKinds }) };
export const ReducedMotion: Story = { ...reducedMotion, render: () => ({ template: allKinds }) };
export const Phone: Story = { ...phoneViewport, render: () => ({ template: allKinds }) };
export const ClearDesk: Story = { render: () => ({ template: clearDesk }) };
export const Sealed: Story = { render: () => ({ template: sealed }) };
export const SealedDark: Story = { ...darkTheme, render: () => ({ template: sealed }) };
export const SealedPhone: Story = { ...phoneViewport, render: () => ({ template: sealed }) };
/** Press-on gesture of `--dur-sig`; reload the story to see it again. */
export const ClearDeskPressed: Story = { render: () => ({ template: clearDeskPressed }) };
export const ClearDeskDark: Story = { ...darkTheme, render: () => ({ template: clearDeskPressed }) };
/** Reduced motion: the stamp is simply there, with no strike. */
export const ClearDeskReducedMotion: Story = {
  ...reducedMotion,
  render: () => ({ template: clearDeskPressed }),
};
export const StartEmpty: Story = { render: () => ({ template: startEmpty }) };
export const StartEmptyDark: Story = { ...darkTheme, render: () => ({ template: startEmpty }) };
export const StartEmptyPhone: Story = { ...phoneViewport, render: () => ({ template: startEmpty }) };
export const ClearDeskPhone: Story = { ...phoneViewport, render: () => ({ template: clearDesk }) };
