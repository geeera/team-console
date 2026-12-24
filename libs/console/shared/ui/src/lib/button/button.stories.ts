import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Icon } from '../icon/icon';
import { Button, IconButton } from './button';

const allVariants = `
  <div style="display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center">
    <button tc-button variant="primary" type="button">{{ 'stories.button.approve' | transloco }}</button>
    <button tc-button variant="secondary" type="button">{{ 'stories.button.reject' | transloco }}</button>
    <button tc-button variant="quiet" type="button">{{ 'stories.button.later' | transloco }}</button>
    <button tc-button variant="danger" type="button">{{ 'stories.button.archive' | transloco }}</button>
    <button tc-button variant="danger-outline" type="button">{{ 'stories.button.archive' | transloco }}</button>
    <button tc-button variant="primary" size="sm" type="button">{{ 'stories.button.small' | transloco }}</button>
    <button tc-button variant="primary" type="button" disabled>{{ 'stories.button.disabled' | transloco }}</button>
    <button tc-button variant="primary" type="button" loading>{{ 'stories.button.saving' | transloco }}</button>
    <button tc-icon-button type="button" [attr.aria-label]="'ui.close' | transloco"><tc-icon name="x" size="lg" /></button>
  </div>
`;

const meta: Meta<Button> = {
  title: 'Kit/Button',
  component: Button,
  decorators: [moduleMetadata({ imports: [Button, IconButton, Icon, TranslocoPipe] })],
  argTypes: {
    variant: { control: 'select', options: ['primary', 'secondary', 'quiet', 'danger', 'danger-outline'] },
    size: { control: 'select', options: ['sm', 'md'] },
  },
  args: { variant: 'primary', size: 'md', block: false, loading: false },
  render: (args) => ({
    props: args,
    template: `<button tc-button [variant]="variant" [size]="size" [block]="block" [loading]="loading" type="button">{{ 'stories.button.approve' | transloco }}</button>`,
  }),
};

export default meta;
type Story = StoryObj<Button>;

export const Playground: Story = {};

export const Variants: Story = { render: () => ({ template: allVariants }) };

export const Dark: Story = { ...darkTheme, render: () => ({ template: allVariants }) };

export const ReducedMotion: Story = { ...reducedMotion, render: () => ({ template: allVariants }) };

export const Phone: Story = {
  ...phoneViewport,
  render: () => ({
    template: `
      <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-2)">
        <button tc-button variant="primary" block type="button">{{ 'stories.button.approveClose' | transloco }}</button>
        <button tc-button variant="secondary" block type="button">{{ 'stories.button.reject' | transloco }}</button>
      </div>
    `,
  }),
};

/** #114: an off command stays focusable and says why next to it; pressing it announces the reason instead. */
export const OffWithReason: Story = {
  render: () => ({
    template: `
      <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-1); justify-items: start">
        <button tc-button off aria-disabled="true" aria-describedby="story-off-why" type="button">
          {{ 'stories.button.run' | transloco }}
        </button>
        <p id="story-off-why" style="margin: 0; font-size: var(--fs-sm); color: var(--text-2)">
          {{ 'stories.button.offReason' | transloco }}
        </p>
      </div>
    `,
  }),
};

/** #107: the ochre draft dot — an unsent New task waits; the accessible name says so in words. */
export const DraftDot: Story = {
  render: () => ({
    template: `
      <div style="display: flex; flex-wrap: wrap; gap: var(--space-3); align-items: center">
        <button tc-button dot type="button" [attr.aria-label]="'stories.button.newTaskDraft' | transloco">
          <tc-icon name="plus" size="sm" />
          {{ 'stories.button.newTask' | transloco }}
        </button>
        <button tc-icon-button dot type="button" [attr.aria-label]="'stories.button.newTaskDraft' | transloco">
          <tc-icon name="plus" />
        </button>
        <button tc-icon-button type="button" [attr.aria-label]="'stories.button.newTask' | transloco">
          <tc-icon name="plus" />
        </button>
      </div>
    `,
  }),
};

/** #775: `wrap` lets a long label take two lines inside a narrow column instead of pushing the page wider. */
export const WrappedLabel: Story = {
  render: () => ({
    template: `
      <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-2); justify-items: start; width: calc(var(--space-16) * 3)">
        <a tc-button wrap href="#">
          <tc-icon name="settings" size="sm" />
          {{ 'stories.button.longLabel' | transloco }}
        </a>
        <button tc-button variant="primary" wrap type="button">{{ 'stories.button.longLabel' | transloco }}</button>
      </div>
    `,
  }),
};

/**
 * #1549: the in-page destructive action (it opens a confirm, whose own button is the filled `danger`). It stands at
 * the end of its row, apart from the others; small, loading and off behave as every variant does.
 */
const dangerOutlineStates = `
  <div style="display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center">
    <button tc-button size="sm" type="button">{{ 'stories.button.reject' | transloco }}</button>
    <button tc-button size="sm" type="button" variant="danger-outline" style="margin-inline-start: auto">{{ 'stories.button.archive' | transloco }}</button>
  </div>
  <div style="display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; margin-top: var(--space-3)">
    <button tc-button variant="danger-outline" type="button">{{ 'stories.button.archive' | transloco }}</button>
    <button tc-button variant="danger-outline" type="button" loading aria-disabled="true">{{ 'stories.button.saving' | transloco }}</button>
    <button tc-button variant="danger-outline" type="button" disabled>{{ 'stories.button.disabled' | transloco }}</button>
    <button tc-button variant="danger-outline" type="button" off aria-disabled="true">{{ 'stories.button.archive' | transloco }}</button>
  </div>
`;

export const DangerOutline: Story = { render: () => ({ template: dangerOutlineStates }) };

export const DangerOutlineDark: Story = { ...darkTheme, render: () => ({ template: dangerOutlineStates }) };

export const DangerOutlinePultDay: Story = { ...pultDay, render: () => ({ template: dangerOutlineStates }) };

export const DangerOutlinePultNight: Story = {
  ...pultNight,
  render: () => ({ template: dangerOutlineStates }),
};
