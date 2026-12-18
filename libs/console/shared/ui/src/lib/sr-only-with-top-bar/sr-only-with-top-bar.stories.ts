import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, tabletViewport } from '../../../.storybook/stories';
import { SrOnlyWithTopBar } from './sr-only-with-top-bar';

/*
 * A page title the shell's top bar already shows under the sidebar's width: visible beside the sidebar, kept only for
 * assistive tech on a tablet and the phone, so the first content moves up by the title's height (#1518).
 */
const page = `
  <div class="tc-page">
    <h1 tcSrOnlyWithTopBar class="tc-page__title" tabindex="-1">{{ 'stories.srOnlyWithTopBar.title' | transloco }}</h1>
    <p style="margin: 0">{{ 'stories.srOnlyWithTopBar.body' | transloco }}</p>
  </div>
`;

const meta: Meta<SrOnlyWithTopBar> = {
  title: 'Kit/SrOnlyWithTopBar',
  decorators: [moduleMetadata({ imports: [SrOnlyWithTopBar, TranslocoPipe] })],
  render: () => ({ template: page }),
};

export default meta;
type Story = StoryObj<SrOnlyWithTopBar>;

export const Wide: Story = {};
export const Dark: Story = { ...darkTheme };
/** The title is gone from view but still the page's h1 for a screen reader. */
export const Tablet: Story = { ...tabletViewport };
export const Phone: Story = { ...phoneViewport };
