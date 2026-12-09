import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { LiveDot } from '../live-dot/live-dot';
import { Monitor } from './monitor';

/* Story-only layout: a screen owns what goes inside the monitor, so the hero strip and the line live here. */
const styles = `
  .page { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: var(--space-6); padding: var(--space-6);
    min-block-size: 100dvh; box-sizing: border-box; }
  .page__title { margin: 0; font-family: var(--font-display); font-size: var(--fs-xl); font-weight: var(--fw-display); }
  .page__note { margin: 0; max-inline-size: var(--log-max); color: var(--text-2); }
  .hero { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-4) var(--space-8); }
  .hero__title { display: flex; align-items: center; gap: var(--space-3); margin: 0; font-family: var(--font-display);
    font-size: var(--fs-lg); font-weight: var(--fw-display); }
  .hero__stats { display: grid; grid-template-columns: repeat(4, minmax(0, auto)); gap: var(--space-6); margin: 0; }
  .hero__stat { display: flex; flex-direction: column-reverse; justify-content: flex-end; }
  .hero__stat dt { color: var(--text-2); font-size: var(--fs-2xs); letter-spacing: var(--ls-caps); text-transform: uppercase; }
  .hero__stat dd { margin: 0; font-family: var(--font-mono); font-size: var(--fs-2xl); font-variant-numeric: tabular-nums;
    line-height: var(--lh-tight); }
  .line { display: flex; align-items: center; gap: var(--space-4); }
  .line__text { display: flex; flex: 1; flex-direction: column; min-inline-size: 0; }
  .line__title { font-weight: var(--fw-semibold); }
  .line__meta { color: var(--text-2); font-size: var(--fs-sm); }
  .line__open { color: var(--accent-text); font-size: var(--fs-sm); font-weight: var(--fw-semibold); }
  @media (max-width: 519.98px) {
    .page { padding: var(--space-4); }
    .hero__stats { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-2); inline-size: 100%; }
    .hero__stat dd { font-size: var(--fs-xl); }
  }
`;

const screen = `
  <main class="page tc-page-grid">
    <h1 class="page__title">{{ 'stories.monitor.pageTitle' | transloco }}</h1>
    <section tc-monitor class="hero" aria-labelledby="monitor-hero">
      <h2 class="hero__title" id="monitor-hero"><tc-live-dot />{{ 'stories.monitor.heroTitle' | transloco }}</h2>
      <dl class="hero__stats">
        <div class="hero__stat"><dt>{{ 'stories.monitor.inWork' | transloco }}</dt><dd>3</dd></div>
        <div class="hero__stat"><dt>{{ 'stories.monitor.waiting' | transloco }}</dt><dd>2</dd></div>
        <div class="hero__stat"><dt>{{ 'stories.monitor.merged' | transloco }}</dt><dd>5</dd></div>
        <div class="hero__stat"><dt>{{ 'stories.monitor.month' | transloco }}</dt><dd>41</dd></div>
      </dl>
    </section>
    <a tc-monitor class="line" href="#run">
      <tc-live-dot />
      <span class="line__text">
        <span class="line__title">{{ 'stories.monitor.lineTitle' | transloco }}</span>
        <span class="line__meta">{{ 'stories.monitor.lineMeta' | transloco }}</span>
      </span>
      <span class="line__open">{{ 'stories.monitor.open' | transloco }} <span aria-hidden="true">→</span></span>
    </a>
    <div tc-monitor paper="plain">
      <p class="page__note">{{ 'stories.monitor.plainNote' | transloco }}</p>
    </div>
    <p class="page__note">{{ 'stories.monitor.pageNote' | transloco }}</p>
  </main>
`;

const meta: Meta<Monitor> = {
  title: 'Kit/Monitor',
  component: Monitor,
  decorators: [moduleMetadata({ imports: [Monitor, LiveDot, TranslocoPipe] })],
  parameters: { layout: 'fullscreen' },
  render: () => ({ template: screen, styles: [styles] }),
};

export default meta;
type Story = StoryObj<Monitor>;

/**
 * Paper Desk, light: the monitor stays ink; the page has no grid. A hero strip and a one-line link; the plain monitor
 * (`paper="plain"`, #1182) is only its words here and a monitor under «Пульт».
 */
export const Paper: Story = {};
/** Paper Desk, dark. */
export const PaperDark: Story = { ...darkTheme };
/** «Пульт», day: the page sits on the instrument grid; the monitor is ink on the light page. */
export const PultDay: Story = { ...pultDay };
/** «Пульт», night. */
export const PultNight: Story = { ...pultNight };
/** Reduced motion: the colour field and the live dots stand still. */
export const ReducedMotion: Story = { ...pultDay, globals: { ...pultDay.globals, ...reducedMotion.globals } };
/** The phone: the hero's figures share the width. */
export const Phone: Story = { ...pultNight, globals: { ...pultNight.globals, ...phoneViewport.globals } };
