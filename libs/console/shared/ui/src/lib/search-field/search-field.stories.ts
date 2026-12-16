import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight } from '../../../.storybook/stories';
import { Field } from '../field/field';
import { SearchField } from './search-field';

/** The decisions filter's search box: standalone with its own name, and inside a `tc-field` with a label. */
@Component({
  selector: 'tc-story-search-field',
  imports: [SearchField, Field, FormsModule, TranslocoPipe],
  template: `
    <div
      style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); max-width: var(--dialog-max-w)"
    >
      <tc-search-field
        [label]="'stories.searchField.label' | transloco"
        [placeholder]="'stories.searchField.placeholder' | transloco"
        [shortcut]="shortcut()"
        [size]="size()"
        [disabled]="disabled()"
        [ngModel]="query()"
        (ngModelChange)="query.set($event)"
      />
      <tc-field [label]="'stories.searchField.label' | transloco" [optionalHint]="false">
        <tc-search-field
          [placeholder]="'stories.searchField.placeholder' | transloco"
          [size]="size()"
          [disabled]="disabled()"
          [ngModel]="query()"
          (ngModelChange)="query.set($event)"
        />
      </tc-field>
      <p style="margin: 0; font-size: var(--fs-sm); color: var(--text-2)">
        {{ 'stories.searchField.typed' | transloco: { value: query() } }}
      </p>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class SearchFieldStory {
  readonly initial = input('');
  readonly shortcut = input('/');
  readonly size = input<'md' | 'sm'>('md');
  readonly disabled = input(false);

  protected readonly query = signal('');

  constructor() {
    queueMicrotask(() => this.query.set(this.initial()));
  }
}

interface StoryArgs {
  readonly initial: string;
  readonly shortcut: string;
  readonly size: 'md' | 'sm';
  readonly disabled: boolean;
}

const meta: Meta<StoryArgs> = {
  title: 'Kit/SearchField',
  decorators: [moduleMetadata({ imports: [SearchFieldStory] })],
  args: { initial: '', shortcut: '/', size: 'md', disabled: false },
  argTypes: { size: { control: 'inline-radio', options: ['md', 'sm'] } },
  render: (args) => ({
    props: args,
    template: `<tc-story-search-field [initial]="initial" [shortcut]="shortcut" [size]="size" [disabled]="disabled" />`,
  }),
};

export default meta;
type Story = StoryObj<StoryArgs>;

export const Empty: Story = {};
export const WithText: Story = { args: { initial: 'TC-408' } };
export const Small: Story = { args: { size: 'sm', initial: 'TC-408' } };
export const NoShortcut: Story = { args: { shortcut: '' } };
export const Disabled: Story = { args: { disabled: true, initial: 'TC-408' } };
export const Dark: Story = { ...darkTheme, args: { initial: 'TC-408' } };
export const PultDay: Story = { ...pultDay, args: { initial: 'TC-408' } };
export const PultNight: Story = { ...pultNight, args: { initial: 'TC-408' } };
/** No keyboard hint on the phone; the clear button is the full tap target. */
export const Phone: Story = { ...phoneViewport, args: { initial: 'TC-408' } };
