import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight } from '../../.storybook/stories';
import { Card } from './card/card';

/**
 * #1423 S2: the one page frame and what sits inside it. `.tc-page` is as wide as the shell's main column up to
 * `--page-w-full`; `.tc-page--wide` and `.tc-page--read` pick the narrower caps. Inside the frame a width belongs to
 * an element type, never to the page: prose at `--measure`, a collection in a `.tc-grid` (tiles of `--grid-min-tile`,
 * cards of `--grid-min-card`, `--fit` for a lone item that should span), a form row in `.tc-form-row`, a list or table
 * as wide as the frame. The header's actions and the content share one right edge, which the ruled kicker below the
 * lead makes visible.
 */
const styles = `
  .demo__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-3); }
  .demo__title { margin: 0; font: var(--type-page-title); }
  .demo__action { display: inline-flex; align-items: center; min-height: var(--control-h); padding: 0 var(--space-4);
    border: var(--border-w) solid var(--border-strong); border-radius: var(--r-md); background: var(--surface);
    color: var(--text); font-weight: var(--fw-semibold); }
  .demo__lead { margin: 0; max-width: var(--measure); color: var(--text-2); }
  .demo__rule { display: flex; align-items: center; gap: var(--space-3); margin: 0; color: var(--text-2);
    font: var(--type-kicker); letter-spacing: var(--ls-kicker); text-transform: uppercase; }
  .demo__rule::after { content: ''; flex: 1; border-top: var(--border-w) solid var(--border); }
  .demo__row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2);
    min-height: var(--control-h); padding: 0 var(--space-4); border: var(--border-w) solid var(--border);
    border-radius: var(--r-md); background: var(--surface); }
  .demo__row + .demo__row { margin-top: var(--space-2); }
  .demo__meta { color: var(--text-3); font: var(--type-meta); }
`;

const tiles = Array.from({ length: 5 }, (_, i) => i + 1)
  .map(
    (n) => `
    <li>
      <tc-card>
        <h3 tc-card-title>{{ 'stories.card.title' | transloco }} ${n}</h3>
        <p>{{ 'stories.card.minimalBody' | transloco }}</p>
      </tc-card>
    </li>`,
  )
  .join('');

const cards = Array.from({ length: 3 }, (_, i) => i + 1)
  .map(
    (n) => `
    <li>
      <tc-card>
        <h3 tc-card-title>{{ 'stories.card.title' | transloco }} ${n}</h3>
        <p>{{ 'stories.card.body' | transloco }}</p>
        <span tc-card-meta>{{ 'stories.card.meta' | transloco }}</span>
      </tc-card>
    </li>`,
  )
  .join('');

const frame = (modifier: string): string => `
  <main class="tc-page ${modifier}">
    <header class="demo__head">
      <h1 class="demo__title">{{ 'stories.stateBlock.deskTitle' | transloco }}</h1>
      <span class="demo__action">{{ 'stories.list.repoAdd' | transloco }}</span>
    </header>
    <p class="demo__lead">{{ 'stories.stateBlock.emptyDescription' | transloco }} {{ 'stories.card.body' | transloco }}</p>
    <h2 class="demo__rule">{{ 'stories.list.repoProject' | transloco }}</h2>
    <ul class="tc-grid tc-grid--tile" aria-label="tiles">${tiles}</ul>
    <h2 class="demo__rule">{{ 'stories.card.kind' | transloco }}</h2>
    <ul class="tc-grid" aria-label="cards">${cards}</ul>
    <h2 class="demo__rule">{{ 'stories.list.ariaProjects' | transloco }}</h2>
    <div>
      <div class="demo__row"><span>{{ 'stories.list.sprintLine' | transloco }}</span><span class="demo__meta">{{ 'stories.list.version' | transloco }}</span></div>
      <div class="demo__row"><span>{{ 'stories.list.staticRow' | transloco }}</span><span class="demo__meta">{{ 'stories.list.version' | transloco }}</span></div>
    </div>
    <h2 class="demo__rule">{{ 'stories.field.repoLabel' | transloco }}</h2>
    <div class="tc-form-row demo__row"><span>{{ 'stories.field.repoHint' | transloco }}</span><span class="demo__meta">{{ 'stories.list.repoAdd' | transloco }}</span></div>
  </main>
`;

const meta: Meta = {
  title: 'Kit/Page layout',
  decorators: [moduleMetadata({ imports: [Card, TranslocoPipe] })],
  parameters: { layout: 'fullscreen' },
  render: () => ({ template: frame(''), styles: [styles] }),
};

export default meta;
type Story = StoryObj;

/** The full frame (`--page-w-full`): tiles three to five across, cards two to three, the list rows edge to edge. */
export const Full: Story = {};
/** `.tc-page--wide` (`--page-w-wide`, 1280): the same frame for settings and forms; it shows only past ≈1600 px. */
export const Wide: Story = { render: () => ({ template: frame('tc-page--wide'), styles: [styles] }) };
/** `.tc-page--read` (`--page-w-read`, 720): one reading column; every grid falls to one track. */
export const Read: Story = { render: () => ({ template: frame('tc-page--read'), styles: [styles] }) };
/** `.tc-grid--fit`: a lone tile spans the frame instead of keeping its track (#1145 X8, now opt-in). */
export const FitSingle: Story = {
  render: () => ({
    template: `
      <main class="tc-page">
        <ul class="tc-grid tc-grid--tile tc-grid--fit" aria-label="one tile">
          <li><tc-card><h3 tc-card-title>{{ 'stories.card.title' | transloco }}</h3><p>{{ 'stories.card.minimalBody' | transloco }}</p></tc-card></li>
        </ul>
        <ul class="tc-grid tc-grid--tile" aria-label="one tile, auto-fill">
          <li><tc-card><h3 tc-card-title>{{ 'stories.card.title' | transloco }}</h3><p>{{ 'stories.card.minimalBody' | transloco }}</p></tc-card></li>
        </ul>
      </main>
    `,
    styles: [styles],
  }),
};
export const Dark: Story = { ...darkTheme };
/** The phone: the frame is the viewport less the gutters; every grid is one track. */
export const Phone: Story = { ...phoneViewport };
export const PultDay: Story = { ...pultDay };
export const PultNight: Story = { ...pultNight };
