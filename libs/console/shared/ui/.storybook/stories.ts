import type { StoryObj } from '@storybook/angular';
import { componentWrapperDecorator } from '@storybook/angular';

/**
 * Every primitive shows the same three extra states, so the file for each one stays about
 * its variants: the dark theme, reduced motion and the phone width. Story-level `globals`
 * pin the toolbar for that story.
 */
export const darkTheme = { globals: { theme: 'dark' } } satisfies Partial<StoryObj>;
export const reducedMotion = { globals: { motion: 'reduce' } } satisfies Partial<StoryObj>;
export const phoneViewport = {
  globals: { viewport: { value: 'iphone', isRotated: false } },
} satisfies Partial<StoryObj>;
/** A tablet: under the sidebar's width, so the shell shows its top bar there too (#1518). */
export const tabletViewport = {
  globals: { viewport: { value: 'ipad', isRotated: false } },
} satisfies Partial<StoryObj>;
/** The «Пульт» skin (#1160) in its day and night schemes; the scheme follows the theme toolbar. */
export const pultDay = { globals: { skin: 'pult', theme: 'light' } } satisfies Partial<StoryObj>;
export const pultNight = { globals: { skin: 'pult', theme: 'dark' } } satisfies Partial<StoryObj>;

/**
 * A fullscreen story is a whole page, so axe expects exactly one `<main>` (`landmark-one-main`) and every block in a
 * landmark (`region`). A story that shows only a page chrome (a header) gets the empty `<main>` the page would have
 * beside it; keep a `<header>` or `<aside>` outside it, or axe flags it as nested (`landmark-banner-is-top-level`).
 */
export const withMainLandmark = componentWrapperDecorator((story) => `${story}<main></main>`);
