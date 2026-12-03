import type { Meta, StoryObj } from '@storybook/angular';
import { PultConsoleProto, type PcDevice, type PcScheme, type PcSkin } from './pult-console-proto';
import type { PcScreen } from './pult-console.mock';

// #1160: the console's key screens in the «Пульт» skin (day and night) and, for comparison, in Paper Desk. The same
// markup and component CSS in every story; only `data-skin` / `data-scheme` on the host change (tokens.css § 11c).

interface PcArgs {
  readonly screen: PcScreen;
  readonly device: PcDevice;
  readonly skin: PcSkin;
  readonly scheme: PcScheme;
}

const meta: Meta<PcArgs> = {
  title: 'Design/1160',
  component: PultConsoleProto,
  parameters: { layout: 'fullscreen' },
  render: (args) => ({
    props: args,
    template: `
      <div [style.width]="device === 'phone' ? '375px' : '1440px'"
           [style.height]="device === 'phone' ? '812px' : '900px'"
           [style.overflow]="'auto'">
        <tc-pult-console-proto [style.min-height]="'100%'"
          [screen]="screen" [device]="device" [skin]="skin" [scheme]="scheme" />
      </div>`,
  }),
  args: { screen: 'overview', device: 'mac', skin: 'pult', scheme: 'night' },
  argTypes: {
    screen: {
      control: 'select',
      options: ['overview', 'board', 'task', 'run', 'pr', 'settings-team', 'runners', 'needs-you', 'sign-in'],
    },
    device: { control: 'inline-radio', options: ['mac', 'phone'] },
    skin: { control: 'inline-radio', options: ['pult', 'paper'] },
    scheme: { control: 'inline-radio', options: ['night', 'day'] },
  },
};
export default meta;

type Story = StoryObj<PcArgs>;

const SCREENS: readonly (readonly [PcScreen, string])[] = [
  ['overview', 'Все проекты'],
  ['board', 'Доска'],
  ['task', 'Задача'],
  ['run', 'Команда'],
  ['pr', 'Пулреквест'],
  ['settings-team', 'Настройки › Команда'],
  ['runners', 'Раннеры'],
  ['needs-you', 'Ждут вас'],
  ['sign-in', 'Вход'],
];
const at = (i: number): PcScreen => SCREENS[i]?.[0] ?? 'overview';
const named = (i: number, device: PcDevice, scheme: PcScheme): Story => ({
  name: `${device === 'mac' ? 'Mac' : 'iPhone'} · ${scheme === 'night' ? 'ночь' : 'день'} · ${SCREENS[i]?.[1] ?? ''}`,
  args: { screen: at(i), device, scheme },
});

export const MacNightOverview = named(0, 'mac', 'night');
export const MacNightBoard = named(1, 'mac', 'night');
export const MacNightTask = named(2, 'mac', 'night');
export const MacNightRun = named(3, 'mac', 'night');
export const MacNightPr = named(4, 'mac', 'night');
export const MacNightSettingsTeam = named(5, 'mac', 'night');
export const MacNightRunners = named(6, 'mac', 'night');
export const MacNightNeedsYou = named(7, 'mac', 'night');
export const MacNightSignIn = named(8, 'mac', 'night');

export const MacDayOverview = named(0, 'mac', 'day');
export const MacDayBoard = named(1, 'mac', 'day');
export const MacDayTask = named(2, 'mac', 'day');
export const MacDayRun = named(3, 'mac', 'day');
export const MacDayPr = named(4, 'mac', 'day');
export const MacDaySettingsTeam = named(5, 'mac', 'day');
export const MacDayRunners = named(6, 'mac', 'day');
export const MacDayNeedsYou = named(7, 'mac', 'day');
export const MacDaySignIn = named(8, 'mac', 'day');

export const PhoneNightOverview = named(0, 'phone', 'night');
export const PhoneNightBoard = named(1, 'phone', 'night');
export const PhoneNightTask = named(2, 'phone', 'night');
export const PhoneNightRun = named(3, 'phone', 'night');
export const PhoneNightPr = named(4, 'phone', 'night');
export const PhoneNightSettingsTeam = named(5, 'phone', 'night');
export const PhoneNightRunners = named(6, 'phone', 'night');
export const PhoneNightNeedsYou = named(7, 'phone', 'night');
export const PhoneNightSignIn = named(8, 'phone', 'night');

export const PhoneDayOverview = named(0, 'phone', 'day');
export const PhoneDayBoard = named(1, 'phone', 'day');
export const PhoneDayNeedsYou = named(7, 'phone', 'day');
export const PhoneDaySettingsTeam = named(5, 'phone', 'day');

export const PaperOverview: Story = {
  name: 'Сравнение · Paper Desk · Все проекты',
  args: { screen: 'overview', skin: 'paper' },
};
export const PaperBoard: Story = {
  name: 'Сравнение · Paper Desk · Доска',
  args: { screen: 'board', skin: 'paper' },
};
