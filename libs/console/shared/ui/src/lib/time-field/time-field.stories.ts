import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Field } from '../field/field';
import { TimeField, type TimeFieldProblem } from './time-field';

/** The schedule's start time (#1037): a 24-hour entry, bounds for the office-hours variant. */
@Component({
  selector: 'tc-story-time-field',
  imports: [TimeField, Field, FormsModule, TranslocoPipe],
  template: `
    <div
      style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); max-width: var(--dialog-max-w)"
    >
      <tc-field
        [label]="'stories.timeField.label' | transloco"
        [hint]="'stories.timeField.hint' | transloco"
        [error]="problem()?.message ?? ''"
        required
      >
        <tc-time-field
          [min]="min()"
          [max]="max()"
          [disabled]="disabled()"
          [ngModel]="value()"
          (ngModelChange)="value.set($event)"
          (problemChange)="problem.set($event)"
        />
      </tc-field>
      <p style="margin: 0; font-size: var(--fs-sm); color: var(--text-2)">
        {{
          'stories.timeField.selected'
            | transloco: { time: value() ?? ('stories.timeField.none' | transloco) }
        }}
      </p>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TimeFieldStory {
  readonly initial = input<string | null>('09:30');
  readonly min = input<string | null>(null);
  readonly max = input<string | null>(null);
  readonly disabled = input(false);
  /** Typed into the field and left, as the owner would. */
  readonly typed = input('');

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly value = signal<string | null>(null);
  protected readonly problem = signal<TimeFieldProblem | null>(null);

  constructor() {
    afterNextRender(() => {
      this.value.set(this.initial());
      const typed = this.typed();
      if (typed !== '') {
        const field = this.host.nativeElement.querySelector('input') as HTMLInputElement;
        field.value = typed;
        field.dispatchEvent(new Event('input'));
        field.dispatchEvent(new Event('blur'));
      }
    });
  }
}

interface StoryArgs {
  readonly initial: string | null;
  readonly min: string | null;
  readonly max: string | null;
  readonly disabled: boolean;
  readonly typed: string;
}

const meta: Meta<StoryArgs> = {
  title: 'Kit/TimeField',
  decorators: [moduleMetadata({ imports: [TimeFieldStory] })],
  args: { initial: '09:30', min: null, max: null, disabled: false, typed: '' },
  render: (args) => ({
    props: args,
    template: `<tc-story-time-field [initial]="initial" [min]="min" [max]="max" [disabled]="disabled" [typed]="typed" />`,
  }),
};

export default meta;
type Story = StoryObj<StoryArgs>;

export const Default: Story = {};
export const Empty: Story = { args: { initial: null } };
/** «0930» read as 09:30 on blur. */
export const TypedLoosely: Story = { args: { initial: null, typed: '0930' } };
export const Invalid: Story = { args: { initial: null, typed: '25:00' } };
export const OutOfBounds: Story = { args: { min: '10:00', max: '18:00', typed: '9:00' } };
export const Disabled: Story = { args: { disabled: true } };
export const Dark: Story = { ...darkTheme };
export const PultDay: Story = { ...pultDay };
export const PultNight: Story = { ...pultNight };
export const Phone: Story = { ...phoneViewport };
export const ReducedMotion: Story = { ...reducedMotion };
