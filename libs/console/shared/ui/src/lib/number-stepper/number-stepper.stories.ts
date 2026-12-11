import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { darkTheme, phoneViewport } from '../../../.storybook/stories';
import { NumberStepper } from './number-stepper';

// The caller words the value; the stories use the «Лимиты» policy's own (#1326).
const states = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); justify-items: start">
    <tc-number-stepper [value]="4" label="Сессий" valueText="4 сессии" decreaseLabel="Меньше сессий" increaseLabel="Больше сессий" />
    <tc-number-stepper [value]="0" label="Сессий" valueText="ждать сброса" emphasis decreaseLabel="Меньше сессий" increaseLabel="Больше сессий" />
    <tc-number-stepper [value]="10" label="Сессий" valueText="10 сессий" decreaseLabel="Меньше сессий" increaseLabel="Больше сессий" />
    <span>
      <tc-number-stepper [value]="3" label="Сессий" valueText="3 сессии" invalid describedBy="story-stepper-error" decreaseLabel="Меньше сессий" increaseLabel="Больше сессий" />
      <p id="story-stepper-error" style="margin: 0; color: var(--danger-text); font-size: var(--fs-sm)">Не больше, чем строкой выше: 2.</p>
    </span>
  </div>
`;

const meta: Meta<NumberStepper> = {
  title: 'Kit/Number stepper',
  component: NumberStepper,
  decorators: [moduleMetadata({ imports: [NumberStepper] })],
};

export default meta;
type Story = StoryObj<NumberStepper>;

/** Steps one at a time with its buttons or the arrow keys; 0 reads as the caller's word, in warning text. */
export const Playground: Story = {
  render: () => ({
    props: { sessions: 2 },
    template: `
      <tc-number-stepper
        [(value)]="sessions"
        [min]="0"
        [max]="10"
        label="Сессий"
        [valueText]="sessions === 0 ? 'ждать сброса' : sessions + ' сесс.'"
        [emphasis]="sessions === 0"
        decreaseLabel="Меньше сессий"
        increaseLabel="Больше сессий"
      />
    `,
  }),
};
/** Middle, the wait word at 0, at its max (plus off), and invalid with its message. */
export const States: Story = { render: () => ({ template: states }) };
export const Dark: Story = { ...darkTheme, render: () => ({ template: states }) };
export const Phone: Story = { ...phoneViewport, render: () => ({ template: states }) };
