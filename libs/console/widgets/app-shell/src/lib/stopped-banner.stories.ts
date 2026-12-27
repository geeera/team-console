import { provideRouter } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { StoppedBanner, type ShellStops } from './stopped-banner';

// The strip above every screen while an account's work is stopped (#1559), from fixed accounts: no request leaves
// Storybook. Language, theme and skin stay on the toolbar.

type Story = StoryObj<StoppedBanner>;

const stoppedAt = '2026-12-25T11:05:00.000Z';
const words: ShellStops['words'] = { when: () => 'сегодня в 14:05' };
const owner = (...names: readonly string[]): ShellStops => ({
  words,
  store: {
    owned: () =>
      names.map((name, index) => ({
        id: name,
        slug: name,
        name,
        role: 'owner',
        stoppedAt: index === 0 ? stoppedAt : null,
      })),
    stopOf: () => ({ stoppedAt, isOwner: true }),
  } as ShellStops['store'],
});

const meta: Meta<StoppedBanner> = {
  title: 'Widgets/Stopped banner',
  component: StoppedBanner,
  parameters: { layout: 'fullscreen' },
  decorators: [
    applicationConfig({
      providers: [provideRouter([]), { provide: ProjectsStore, useValue: { bySlug: () => undefined } }],
    }),
  ],
  args: { stops: owner('Студия Север') },
};
export default meta;

export const Owner: Story = {};
export const OwnerDark: Story = { globals: { theme: 'dark' } };
/** The first sentence and the button say enough. */
export const OwnerPhone: Story = { globals: { viewport: { value: 'iphone', isRotated: false } } };
/** An owner of several accounts reads which one is stopped. */
export const Named: Story = { args: { stops: owner('Студия Север', 'Личный') } };
/** Only on that account's project screens, with nothing to press. */
export const Member: Story = {
  args: {
    slug: 'atlas',
    stops: {
      words,
      store: {
        owned: () => [],
        stopOf: () => ({ stoppedAt, isOwner: false }),
      } as unknown as ShellStops['store'],
    },
  },
};
