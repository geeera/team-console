import type { Meta, StoryObj } from '@storybook/angular';
import { TeamGraphProto, type ProtoDevice, type ProtoVariant, type ProtoView } from './team-graph-proto';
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

// #781 design prototype: the team as a live graph, every state of UX spec §4 over mock data, on a Mac frame and a
// phone frame. Theme, motion and language come from the toolbar. Click a node to open its details; «Вариант Б»
// stories add the quick on/off switch and model choice in the details, for the owner to compare with «Вариант А».

interface ProtoArgs {
  readonly scenario: Scenario;
  readonly device: ProtoDevice;
  readonly variant: ProtoVariant;
  readonly initialSelection: NodeId | null;
  readonly initialView: ProtoView;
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
          [initialSelection]="initialSelection"
          [initialView]="initialView" />
      </div>`,
  }),
  args: { scenario: RUNNING, device: 'mac', variant: 'a', initialSelection: null, initialView: 'graph' },
  argTypes: {
    scenario: { control: false },
    device: { control: 'inline-radio', options: ['mac', 'phone'] },
    variant: { control: 'inline-radio', options: ['a', 'b'] },
    initialView: { control: 'inline-radio', options: ['graph', 'steps', 'list'] },
  },
};
export default meta;

type Story = StoryObj<ProtoArgs>;

const phone = { device: 'phone' as const };

// Mac
export const MacRunning: Story = { name: 'Mac · Идёт прогон' };
export const MacRunningDetailsA: Story = {
  name: 'Mac · Подробности (вариант А)',
  args: { initialSelection: 'devs' },
};
export const MacRunningDetailsB: Story = {
  name: 'Mac · Подробности (вариант Б)',
  args: { initialSelection: 'devs', variant: 'b' },
};
export const MacGateDetailsB: Story = {
  name: 'Mac · Проверка QA (вариант Б)',
  args: { initialSelection: 'qa', variant: 'b' },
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
export const PhoneDetailsA: Story = {
  name: 'Phone · Подробности (вариант А)',
  args: { ...phone, initialSelection: 'devs' },
};
export const PhoneDetailsB: Story = {
  name: 'Phone · Подробности (вариант Б)',
  args: { ...phone, initialSelection: 'devs', variant: 'b' },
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
