import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Button } from '../button/button';
import { Chip } from '../chip/chip';
import { LiveDot } from '../live-dot/live-dot';
import { Card } from './card';

const decision = (stamp: string, seal = 'null', id = 'card-title') => `
  <tc-card [stamp]="${stamp}" [seal]="${seal}" tabindex="0" aria-labelledby="${id}">
    <span tc-card-kind>{{ 'stories.card.kind' | transloco }}</span>
    <span tc-card-number>#13</span>
    <h3 tc-card-title id="${id}">{{ 'stories.card.title' | transloco }}</h3>
    <p>{{ 'stories.card.body' | transloco }}</p>
    <button tc-button tc-card-action variant="primary" type="button">{{ 'stories.button.approveClose' | transloco }}</button>
    <button tc-button tc-card-action type="button">{{ 'stories.button.reject' | transloco }}</button>
    <span tc-card-meta>{{ 'stories.card.meta' | transloco }}</span>
  </tc-card>
`;

const meta: Meta<Card> = {
  title: 'Kit/Card',
  component: Card,
  decorators: [moduleMetadata({ imports: [Card, Button, Chip, LiveDot, TranslocoPipe] })],
  argTypes: { stamp: { control: 'select', options: [null, 'positive', 'negative', 'neutral'] } },
  args: { stamp: null, flush: false, live: false, stampAside: false },
  render: (args) => ({
    props: args,
    template: `
      <tc-card [stamp]="stamp" [flush]="flush" [live]="live" [stampAside]="stampAside" tabindex="0" aria-labelledby="card-title">
        <span tc-card-kind>{{ 'stories.card.kind' | transloco }}</span>
        <span tc-card-number>#13</span>
        <h3 tc-card-title id="card-title">{{ 'stories.card.title' | transloco }}</h3>
        <p>{{ 'stories.card.body' | transloco }}</p>
        <button tc-button tc-card-action variant="primary" type="button">{{ 'stories.button.approveClose' | transloco }}</button>
        <button tc-button tc-card-action type="button">{{ 'stories.button.reject' | transloco }}</button>
        <span tc-card-meta>{{ 'stories.card.meta' | transloco }}</span>
      </tc-card>
    `,
  }),
};

export default meta;
type Story = StoryObj<Card>;

export const Decision: Story = {};

export const Stamped: Story = {
  render: () => ({
    template: `
      <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4)">
        ${decision("'positive'")}
        ${decision("'negative'")}
        ${decision("'neutral'")}
      </div>
    `,
  }),
};

/** #1167: `data-theme` on any element scopes the kit tokens — a dark frame inside a light page, and the reverse. */
export const ScopedTheme: Story = {
  globals: { theme: 'light' },
  render: () => ({
    template: `
      <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); padding: var(--space-4); background: var(--bg); color: var(--text)">
        ${decision("'positive'")}
        <div data-theme="dark" style="padding: var(--space-4); border-radius: var(--r-md); background: var(--bg); color: var(--text)">
          ${decision("'neutral'", 'null', 'card-title-dark')}
        </div>
      </div>
    `,
  }),
};

/** #361: the release card answered /go — a large round seal with words, the card giving a little under it. */
const sealedRender = () => ({ template: decision("'positive'", "'stories.card.seal' | transloco") });
export const Sealed: Story = { render: sealedRender };

export const Minimal: Story = {
  render: () => ({
    template: `
      <tc-card flush>
        <h3 tc-card-title>{{ 'stories.card.minimalTitle' | transloco }}</h3>
        <p>{{ 'stories.card.minimalBody' | transloco }}</p>
      </tc-card>
    `,
  }),
};

/** #1423 S4b (V6): a long body stops short of the stamp instead of running under it; compare with `Phone`. */
export const StampAside: Story = { args: { stamp: 'positive', stampAside: true } };
export const StampAsidePhone: Story = { ...phoneViewport, args: { stamp: 'positive', stampAside: true } };

export const Dark: Story = { ...darkTheme, args: { stamp: 'positive' } };
export const ReducedMotion: Story = { ...reducedMotion, args: { stamp: 'positive' } };
export const SealedDark: Story = { ...darkTheme, render: sealedRender };
export const SealedReducedMotion: Story = { ...reducedMotion, render: sealedRender };
export const SealedPhone: Story = { ...phoneViewport, render: sealedRender };
export const Phone: Story = { ...phoneViewport, args: { stamp: null } };

/** The radius a surface reads, --r-surface (#1181): --r-lg on paper, the crisper --r-md under «Пульт». */
export const PultDay: Story = { ...pultDay, args: { stamp: 'positive' } };
export const PultNight: Story = { ...pultNight, args: { stamp: 'positive' } };

/**
 * #1181: running work — the accent edge and a soft glow beside an idle card. The words and the live dot carry the state;
 * the glow only decorates it.
 */
const live = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4)">
    <tc-card live tabindex="0" aria-labelledby="card-live">
      <span tc-card-kind><tc-live-dot />{{ 'stories.card.running' | transloco }}</span>
      <span tc-card-number>#13</span>
      <h3 tc-card-title id="card-live">{{ 'stories.card.title' | transloco }}</h3>
      <p>{{ 'stories.card.body' | transloco }}</p>
      <span tc-card-meta>{{ 'stories.card.meta' | transloco }}</span>
    </tc-card>
    <tc-card tabindex="0" aria-labelledby="card-idle">
      <span tc-card-kind>{{ 'stories.card.kind' | transloco }}</span>
      <span tc-card-number>#14</span>
      <h3 tc-card-title id="card-idle">{{ 'stories.card.minimalTitle' | transloco }}</h3>
      <p>{{ 'stories.card.minimalBody' | transloco }}</p>
    </tc-card>
  </div>
`;

const liveRender = () => ({ template: live });
export const Live: Story = { render: liveRender };
export const LiveDark: Story = { ...darkTheme, render: liveRender };
export const LivePultDay: Story = { ...pultDay, render: liveRender };
export const LivePultNight: Story = { ...pultNight, render: liveRender };
/** The glow is static and simply appears; the live dot stops pulsing. */
export const LiveReducedMotion: Story = {
  globals: { ...pultNight.globals, ...reducedMotion.globals },
  render: liveRender,
};
export const LivePhone: Story = { ...phoneViewport, render: liveRender };
