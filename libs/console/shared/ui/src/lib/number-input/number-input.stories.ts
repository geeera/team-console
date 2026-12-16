import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Field } from '../field/field';
import { NumberInput, type NumberInputProblem } from './number-input';

/** Three numbers from Settings › Team and «Лимиты»: a whole count with cells, a percentage, minutes with a unit. */
@Component({
  selector: 'tc-story-number-input',
  imports: [NumberInput, Field, FormsModule, TranslocoPipe],
  template: `
    <div
      style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); max-width: var(--dialog-max-w)"
    >
      <tc-field
        [label]="'stories.numberInput.sessions' | transloco"
        [hint]="'stories.numberInput.sessionsHint' | transloco"
        [error]="sessionsProblem()?.message ?? ''"
        required
      >
        <tc-number-input
          #sessions
          [min]="0"
          [max]="10"
          [steppers]="steppers()"
          [disabled]="disabled()"
          [size]="size()"
          [ngModel]="sessionsValue()"
          (ngModelChange)="sessionsValue.set($event)"
          (problemChange)="sessionsProblem.set($event)"
        />
      </tc-field>
      <tc-field [label]="'stories.numberInput.share' | transloco" [error]="shareProblem()?.message ?? ''">
        <tc-number-input
          [min]="0"
          [max]="100"
          [step]="5"
          suffix="%"
          [steppers]="steppers()"
          [disabled]="disabled()"
          [size]="size()"
          [ngModel]="shareValue()"
          (ngModelChange)="shareValue.set($event)"
          (problemChange)="shareProblem.set($event)"
        />
      </tc-field>
      <tc-field
        [label]="'stories.numberInput.offlineAfter' | transloco"
        [error]="minutesProblem()?.message ?? ''"
      >
        <tc-number-input
          [min]="1"
          [step]="0.5"
          [suffix]="'stories.numberInput.minutes' | transloco"
          [disabled]="disabled()"
          [size]="size()"
          [ngModel]="minutesValue()"
          (ngModelChange)="minutesValue.set($event)"
          (problemChange)="minutesProblem.set($event)"
        />
      </tc-field>
      <p style="margin: 0; font-size: var(--fs-sm); color: var(--text-2)">
        {{
          'stories.numberInput.value'
            | transloco
              : {
                  value:
                    (sessionsValue() ?? ('stories.numberInput.empty' | transloco)) +
                    ' · ' +
                    (shareValue() ?? ('stories.numberInput.empty' | transloco)) +
                    ' · ' +
                    (minutesValue() ?? ('stories.numberInput.empty' | transloco)),
                }
        }}
      </p>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class NumberInputStory {
  readonly steppers = input(false);
  readonly disabled = input(false);
  readonly size = input<'md' | 'sm'>('md');
  /** Typed into the first field and left, as the owner would. */
  readonly typed = input('');

  protected readonly sessionsValue = signal<number | null>(4);
  protected readonly shareValue = signal<number | null>(35);
  protected readonly minutesValue = signal<number | null>(2.5);
  protected readonly sessionsProblem = signal<NumberInputProblem | null>(null);
  protected readonly shareProblem = signal<NumberInputProblem | null>(null);
  protected readonly minutesProblem = signal<NumberInputProblem | null>(null);
}

interface StoryArgs {
  readonly steppers: boolean;
  readonly disabled: boolean;
  readonly size: 'md' | 'sm';
}

const meta: Meta<StoryArgs> = {
  title: 'Kit/NumberInput',
  decorators: [moduleMetadata({ imports: [NumberInputStory] })],
  args: { steppers: false, disabled: false, size: 'md' },
  argTypes: { size: { control: 'inline-radio', options: ['md', 'sm'] } },
  render: (args) => ({
    props: args,
    template: `<tc-story-number-input [steppers]="steppers" [disabled]="disabled" [size]="size" />`,
  }),
};

export default meta;
type Story = StoryObj<StoryArgs>;

export const Typed: Story = {};
export const WithSteppers: Story = { args: { steppers: true } };
export const Small: Story = { args: { steppers: true, size: 'sm' } };
export const Disabled: Story = { args: { steppers: true, disabled: true } };
/** Blur after typing «12» into a 0…10 field, and «abc» into the percentage: the field says why, the text stays. */
export const Invalid: Story = {
  args: { steppers: true },
  play: async ({ canvasElement }) => {
    const inputs = canvasElement.querySelectorAll<HTMLInputElement>('input');
    const set = (input: HTMLInputElement | undefined, text: string): void => {
      if (input === undefined) {
        return;
      }
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('blur'));
    };
    set(inputs[0], '12');
    set(inputs[1], 'abc');
  },
};
export const Dark: Story = { ...darkTheme, args: { steppers: true } };
export const PultDay: Story = { ...pultDay, args: { steppers: true } };
export const PultNight: Story = { ...pultNight, args: { steppers: true } };
export const Phone: Story = { ...phoneViewport, args: { steppers: true } };
export const ReducedMotion: Story = { ...reducedMotion, args: { steppers: true } };
