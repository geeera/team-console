import type { Meta, StoryObj } from '@storybook/angular';
import {
  TeamGraphProto,
  type ProtoDevice,
  type ProtoLook,
  type ProtoVariant,
  type ProtoView,
} from './team-graph-proto';
import {
  ENDED,
  IDLE,
  LOAD_ERROR,
  LOADING,
  MEMBER,
  OFFLINE_RUNNER,
  PAUSED,
  PROBLEM,
  RUNNING,
  STALE,
  WAITING,
  type NodeId,
  type Scenario,
} from './team-graph.mock';

// #781 design prototype, the approved look (owner, 2026-12-03): direction «Пульт» with the «Влито» stamp of
// «Печать», variant Б (quick on/off and model in the details) by default. Every state of UX spec §4 over mock data,
// on a Mac frame and a phone frame; theme, motion and language from the toolbar. The `look` control shows the
// other directions and the first look (`v1`) for comparison.

interface ProtoArgs {
  readonly scenario: Scenario;
  readonly device: ProtoDevice;
  readonly variant: ProtoVariant;
  readonly initialSelection: NodeId | null;
  readonly initialView: ProtoView;
  readonly look: ProtoLook;
}

const meta: Meta<ProtoArgs> = {
  title: 'Design/781 Team graph',
  component: TeamGraphProto,
  parameters: { layout: 'fullscreen' },
  render: (args) => ({
    props: args,
    template: `
      <div [style.box-sizing]="'border-box'"
           [style.width]="device === 'phone' ? '375px' : '1440px'"
           [style.min-height]="device === 'phone' ? '812px' : '860px'"
           [style.padding]="device === 'phone' ? '16px' : '32px'"
           [style.position]="'relative'"
           [style.overflow]="'hidden'"
           [style.background]="'var(--bg)'">
        <tc-team-graph-proto
          [scenario]="scenario"
          [device]="device"
          [variant]="variant"
          [look]="look"
          [live]="true"
          [initialSelection]="initialSelection"
          [initialView]="initialView" />
      </div>`,
  }),
  args: {
    scenario: RUNNING,
    device: 'mac',
    variant: 'b',
    look: 'night',
    initialSelection: null,
    initialView: 'graph',
  },
  argTypes: {
    scenario: { control: false },
    device: { control: 'inline-radio', options: ['mac', 'phone'] },
    variant: { control: 'inline-radio', options: ['a', 'b'] },
    initialView: { control: 'inline-radio', options: ['graph', 'steps', 'list'] },
    look: { control: 'inline-radio', options: ['night', 'studio', 'paper', 'v1'] },
  },
};
export default meta;

type Story = StoryObj<ProtoArgs>;

const phone = { device: 'phone' as const };

// Mac
export const MacRunning: Story = { name: 'Mac · Идёт прогон' };
export const MacRunningDetails: Story = {
  name: 'Mac · Подробности: разработчики',
  args: { initialSelection: 'devs' },
};
export const MacGateDetails: Story = {
  name: 'Mac · Подробности: проверка QA',
  args: { initialSelection: 'qa' },
};
export const MacRunningDetailsA: Story = {
  name: 'Mac · Подробности, вариант А (для сравнения)',
  args: { initialSelection: 'devs', variant: 'a' },
};
export const MacWaiting: Story = { name: 'Mac · Ждёт вас', args: { scenario: WAITING } };
export const MacProblem: Story = {
  name: 'Mac · Сбой и доработка',
  args: { scenario: PROBLEM, initialSelection: 'devs' },
};
export const MacPaused: Story = { name: 'Mac · Пауза (бюджет)', args: { scenario: PAUSED } };
export const MacRunnerOffline: Story = { name: 'Mac · Раннер не в сети', args: { scenario: OFFLINE_RUNNER } };
export const MacIdle: Story = { name: 'Mac · Не запущена', args: { scenario: IDLE } };
export const MacEnded: Story = { name: 'Mac · Прогон завершён', args: { scenario: ENDED } };
export const MacStale: Story = { name: 'Mac · Не удалось обновить', args: { scenario: STALE } };
export const MacLoading: Story = { name: 'Mac · Загрузка', args: { scenario: LOADING } };
export const MacError: Story = { name: 'Mac · Ошибка загрузки', args: { scenario: LOAD_ERROR } };
export const MacMember: Story = {
  name: 'Mac · Участник (только чтение)',
  args: { scenario: MEMBER, initialSelection: 'reviewer' },
};
export const MacList: Story = { name: 'Mac · Списком (доступность)', args: { initialView: 'list' } };
export const MacSteps: Story = { name: 'Mac · Шаги', args: { initialView: 'steps' } };

// Phone
export const PhoneRunning: Story = { name: 'Phone · Идёт прогон', args: { ...phone } };
export const PhoneDetails: Story = {
  name: 'Phone · Подробности: разработчики',
  args: { ...phone, initialSelection: 'devs' },
};
export const PhoneWaiting: Story = { name: 'Phone · Ждёт вас', args: { ...phone, scenario: WAITING } };
export const PhoneProblem: Story = {
  name: 'Phone · Сбой и доработка',
  args: { ...phone, scenario: PROBLEM },
};
export const PhonePaused: Story = { name: 'Phone · Пауза', args: { ...phone, scenario: PAUSED } };
export const PhoneIdle: Story = { name: 'Phone · Не запущена', args: { ...phone, scenario: IDLE } };
export const PhoneLoading: Story = { name: 'Phone · Загрузка', args: { ...phone, scenario: LOADING } };
export const PhoneList: Story = { name: 'Phone · Списком', args: { ...phone, initialView: 'list' } };
export const PhoneRunnerOffline: Story = {
  name: 'Phone · Раннер не в сети',
  args: { ...phone, scenario: OFFLINE_RUNNER },
};
export const PhoneEnded: Story = { name: 'Phone · Прогон завершён', args: { ...phone, scenario: ENDED } };
export const PhoneStale: Story = { name: 'Phone · Не удалось обновить', args: { ...phone, scenario: STALE } };
export const PhoneError: Story = {
  name: 'Phone · Ошибка загрузки',
  args: { ...phone, scenario: LOAD_ERROR },
};
export const PhoneMember: Story = {
  name: 'Phone · Участник (только чтение)',
  args: { ...phone, scenario: MEMBER, initialSelection: 'reviewer' },
};
export const PhoneSteps: Story = { name: 'Phone · Шаги', args: { ...phone, initialView: 'steps' } };
