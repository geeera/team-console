import { provideRouter } from '@angular/router';
import {
  BOARD_FIXTURE,
  boardFeatureOf,
  DesignBoardApi,
  type DesignBoardFailure,
  type DesignBoardRead,
  type DesignLiveDoc,
} from '@console/entities/design-board';
import type { DesignBoardDto } from '@shared/contracts';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { DesignCanvas } from './design-canvas';

// The canvas states of #780 S5 (UX spec §5, C0–C9) over a fake read: no request leaves Storybook except the screens'
// own file route, which answers nothing here, so screenshot slots show their «Не удалось загрузить» state (C3).
// Live frames stay on their snapshot: Storybook serves no design renderer.

// The kit Storybook's toolbar globals (`.storybook/stories.ts`); repeated here rather than imported across projects.
const phone = { globals: { viewport: { value: 'iphone', isRotated: false } } } satisfies Partial<Story>;
const dark = { globals: { theme: 'dark' } } satisfies Partial<Story>;

type Fake = DesignBoardDto | 'pending' | DesignBoardFailure;

function withBoard(fake: Fake, thenFail = false) {
  let reads = 0;
  const api: Pick<DesignBoardApi, 'board' | 'liveDoc'> = {
    board: async (): Promise<DesignBoardRead<DesignBoardDto>> => {
      reads += 1;
      if (fake === 'pending') return new Promise(() => undefined);
      if (typeof fake === 'string') return { ok: false, failure: fake };
      if (thenFail && reads > 1) return { ok: false, failure: 'offline' };
      return { ok: true, value: fake };
    },
    liveDoc: async (): Promise<DesignBoardRead<DesignLiveDoc | null>> => ({ ok: true, value: null }),
  };
  return [applicationConfig({ providers: [provideRouter([]), { provide: DesignBoardApi, useValue: api }] })];
}

const meta: Meta<DesignCanvas> = {
  title: 'Widgets/Design canvas',
  component: DesignCanvas,
  args: { slug: 'tc' },
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj<DesignCanvas>;

const EMPTY: DesignBoardDto = { ...BOARD_FIXTURE, features: [] };
const NO_SCREENS: DesignBoardDto = {
  ...BOARD_FIXTURE,
  decisions: [],
  features: [boardFeatureOf(1042, 'Старт и стоп', []), boardFeatureOf(1043, 'Пауза', [])],
};
const PARTIAL: DesignBoardDto = { ...BOARD_FIXTURE, partial: ['pr-heads', 'decisions'] };

/** Each state on a Mac and an iPhone, in light and dark. */
function variants(decorators: ReturnType<typeof withBoard>): Record<string, Story> {
  return {
    mac: { decorators },
    macDark: { decorators, ...dark },
    phone: { decorators, ...phone },
    phoneDark: { decorators, globals: { ...phone.globals, ...dark.globals } },
  };
}

const loading = variants(withBoard('pending'));
const loaded = variants(withBoard(BOARD_FIXTURE));
const partial = variants(withBoard(PARTIAL));
const empty = variants(withBoard(EMPTY));
const noScreens = variants(withBoard(NO_SCREENS));
const failed = variants(withBoard('unavailable'));
const notInstalled = variants(withBoard('not-installed'));

/** C0: skeleton frames and «Загружаем холст…». */
export const C0Loading = loading['mac'];
export const C0LoadingDark = loading['macDark'];
export const C0LoadingPhone = loading['phone'];
export const C0LoadingPhoneDark = loading['phoneDark'];
/** C1 + C2: the board, opened on the frame that waits for the owner, with «Ждут вашего утверждения». */
export const C1Loaded = loaded['mac'];
export const C1LoadedDark = loaded['macDark'];
export const C1LoadedPhone = loaded['phone'];
export const C1LoadedPhoneDark = loaded['phoneDark'];
/** C4: the partial callout over the board. */
export const C4Partial = partial['mac'];
export const C4PartialDark = partial['macDark'];
export const C4PartialPhone = partial['phone'];
export const C4PartialPhoneDark = partial['phoneDark'];
/** C5: no designs; decisions still on the board. */
export const C5Empty = empty['mac'];
export const C5EmptyDark = empty['macDark'];
export const C5EmptyPhone = empty['phone'];
export const C5EmptyPhoneDark = empty['phoneDark'];
/** C6: features without screens yet. */
export const C6NoScreens = noScreens['mac'];
export const C6NoScreensDark = noScreens['macDark'];
export const C6NoScreensPhone = noScreens['phone'];
export const C6NoScreensPhoneDark = noScreens['phoneDark'];
/** C7: the first read failed, and the app missing from the repository. */
export const C7Error = failed['mac'];
export const C7ErrorDark = failed['macDark'];
export const C7ErrorPhone = failed['phone'];
export const C7ErrorPhoneDark = failed['phoneDark'];
export const C7NotInstalled = notInstalled['mac'];
export const C7NotInstalledPhoneDark = notInstalled['phoneDark'];
/** C7 offline: «Проверить снова» fails and the last board stays, with the stale line. */
export const C7Stale: Story = {
  decorators: withBoard(BOARD_FIXTURE, true),
  play: async ({ canvasElement }) => {
    // The board arrives a tick after the first render.
    await new Promise((resolve) => setTimeout(resolve, 100));
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="canvas-check-again"]')?.click();
  },
};
/** C8: the jump field finds nothing (type into «Перейти к…»). C9: a member sees the same board, nothing more. */
export const C8C9JumpAndMember = loaded['mac'];
