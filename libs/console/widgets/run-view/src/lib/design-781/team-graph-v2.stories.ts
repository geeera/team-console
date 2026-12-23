import type { Meta, StoryObj } from '@storybook/angular';
import { TeamGraphProto, type ProtoDevice, type ProtoLook } from './team-graph-proto';
import { RUNNING, type NodeId, type Scenario } from './team-graph.mock';

// #781 v2: three visual directions over the approved structure, on the «running» state, for the owner to pick one
// (2026-12-03: «больше вау эффекта»). Variant Б (quick on/off and model in the details) is the default. A merge
// lands every few seconds so the merge moment can be seen; theme and motion come from the toolbar.

interface V2Args {
  readonly scenario: Scenario;
  readonly device: ProtoDevice;
  readonly look: ProtoLook;
  readonly initialSelection: NodeId | null;
}

const meta: Meta<V2Args> = {
  title: 'Design/781 v2',
  component: TeamGraphProto,
  parameters: { layout: 'fullscreen' },
  render: (args) => ({
    props: args,
    template: `
      <div [style.box-sizing]="'border-box'"
           [style.width]="device === 'phone' ? '375px' : '1440px'"
           [style.min-height]="device === 'phone' ? '812px' : '900px'"
           [style.padding]="device === 'phone' ? '16px' : '32px'"
           [style.position]="'relative'"
           [style.overflow]="'hidden'"
           [style.background]="'var(--bg)'">
        <tc-team-graph-proto
          variant="b"
          [live]="true"
          [scenario]="scenario"
          [device]="device"
          [look]="look"
          [initialSelection]="initialSelection" />
      </div>`,
  }),
  args: { scenario: RUNNING, device: 'mac', look: 'studio', initialSelection: null },
  argTypes: {
    scenario: { control: false },
    device: { control: 'inline-radio', options: ['mac', 'phone'] },
    look: { control: 'inline-radio', options: ['studio', 'night', 'paper', 'v1'] },
  },
};
export default meta;

type Story = StoryObj<V2Args>;

export const StudioMac: Story = { name: '1 · Студия · Mac', args: { look: 'studio' } };
export const StudioPhone: Story = { name: '1 · Студия · iPhone', args: { look: 'studio', device: 'phone' } };
export const StudioDetails: Story = {
  name: '1 · Студия · подробности',
  args: { look: 'studio', initialSelection: 'devs' },
};

export const NightMac: Story = { name: '2 · Пульт · Mac', args: { look: 'night' } };
export const NightPhone: Story = { name: '2 · Пульт · iPhone', args: { look: 'night', device: 'phone' } };
export const NightDetails: Story = {
  name: '2 · Пульт · подробности',
  args: { look: 'night', initialSelection: 'devs' },
};

export const PaperMac: Story = { name: '3 · Печать · Mac', args: { look: 'paper' } };
export const PaperPhone: Story = { name: '3 · Печать · iPhone', args: { look: 'paper', device: 'phone' } };
export const PaperDetails: Story = {
  name: '3 · Печать · подробности',
  args: { look: 'paper', initialSelection: 'devs' },
};
