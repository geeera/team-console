import { inject, provideEnvironmentInitializer } from '@angular/core';
import { provideConsoleI18n } from '@console/shared/i18n';
import { type Skin, SkinStore } from '@console/shared/persisted-state';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { SkinSetting } from './skin-setting';

interface Args {
  readonly skin: Skin;
}

const meta: Meta<Args> = {
  title: 'Features/Skin/Setting',
  render: () => ({
    moduleMetadata: { imports: [SkinSetting] },
    template: `<div style="max-width: var(--task-pane-w)"><tc-skin-setting /></div>`,
  }),
};

export default meta;
type Story = StoryObj<Args>;

const story = (skin: Skin): Story => ({
  args: { skin },
  decorators: [
    applicationConfig({
      providers: [provideConsoleI18n(), provideEnvironmentInitializer(() => inject(SkinStore).setSkin(skin))],
    }),
  ],
});

/** The default until the flip (#1185): Paper Desk. */
export const Classic = story('classic');
/** «Пульт», chosen on this device. */
export const Pult = story('pult');
