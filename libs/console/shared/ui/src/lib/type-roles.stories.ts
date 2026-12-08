import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight } from '../../.storybook/stories';

/**
 * #1145 T3: the type roles, each a `font` shorthand that pairs a size with its line height. Components use
 * `font: var(--type-…)`, so a meta line under a title is 12/1.4 instead of inheriting the body's 1.55. The kicker
 * role is only the font; the uppercase and the tracking come with the `.tc-kicker` class.
 */
const roles = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); max-width: var(--log-max)">
    <p style="margin: 0; font: var(--type-kicker); text-transform: uppercase; letter-spacing: var(--ls-kicker); color: var(--text-3)">
      {{ 'stories.card.kind' | transloco }}
    </p>
    <h1 style="margin: 0; font: var(--type-page-title)">{{ 'stories.stateBlock.deskTitle' | transloco }}</h1>
    <h2 style="margin: 0; font: var(--type-section-title)">{{ 'stories.callout.leftTitle' | transloco }}</h2>
    <h3 style="margin: 0; font: var(--type-card-title)">{{ 'stories.card.title' | transloco }}</h3>
    <h4 style="margin: 0; font: var(--type-row-title)">{{ 'stories.statusCard.offTitle' | transloco }}</h4>
    <p style="margin: 0; font: var(--type-body)">{{ 'stories.card.body' | transloco }}</p>
    <p style="margin: 0; font: var(--type-meta); color: var(--text-2)">{{ 'stories.list.pausedSince' | transloco }}</p>
  </div>
`;

const meta: Meta = {
  title: 'Kit/Type roles',
  decorators: [moduleMetadata({ imports: [TranslocoPipe] })],
  render: () => ({ template: roles }),
};

export default meta;
type Story = StoryObj;

export const Roles: Story = {};
export const Dark: Story = { ...darkTheme };
export const Phone: Story = { ...phoneViewport };
export const PultDay: Story = { ...pultDay };
export const PultNight: Story = { ...pultNight };
