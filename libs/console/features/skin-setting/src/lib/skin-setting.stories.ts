import { provideConsoleI18n } from '@console/shared/i18n';
import {
  memoryPersistedStateStorage,
  PERSISTED_STATE_STORAGE,
  type Skin,
} from '@console/shared/persisted-state';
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
      providers: [
        provideConsoleI18n(),
        {
          provide: PERSISTED_STATE_STORAGE,
          useValue: memoryPersistedStateStorage(
            JSON.stringify({
              version: 1,
              activeSlug: null,
              pinned: [],
              collapsed: false,
              projects: {},
              skin,
            }),
          ),
        },
      ],
    }),
  ],
});

/** The default until the flip (#1185): Paper Desk. */
export const Classic = story('classic');
/** «Пульт», chosen on this device. */
export const Pult = story('pult');
