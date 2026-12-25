import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, reducedMotion } from '../../../.storybook/stories';
import { DatePicker } from '../date-picker/date-picker';
import { NumberInput } from '../number-input/number-input';
import { SearchField } from '../search-field/search-field';
import { Select } from '../select/select';
import { TimeField } from '../time-field/time-field';
import { Field, FieldControl } from './field';

const form = `
  <form style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); max-width: var(--dialog-max-w)" autocomplete="off">
    <tc-field [label]="'stories.field.repoLabel' | transloco" [hint]="'stories.field.repoHint' | transloco" required>
      <input tcInput type="text" name="repo" placeholder="geeera/team-console" />
    </tc-field>
    <tc-field [label]="'stories.field.repoLabel' | transloco" [error]="'stories.field.repoInvalidError' | transloco" required>
      <input tcInput type="text" name="repo-invalid" value="team console" />
    </tc-field>
    <tc-field [label]="'stories.field.repoLabel' | transloco" [hint]="'stories.field.repoHint' | transloco" [note]="'stories.field.repoNote' | transloco" required>
      <input tcInput type="text" name="repo-note" value="geeera/team-console" />
    </tc-field>
    <tc-field [label]="'stories.field.reasonLabel' | transloco" [hint]="'stories.field.reasonHint' | transloco">
      <textarea tcInput name="reason" rows="3"></textarea>
    </tc-field>
    <tc-field [label]="'stories.field.langLabel' | transloco">
      <tc-select
        value="ru"
        [options]="[
          { value: 'ru', label: ('stories.field.langRu' | transloco) },
          { value: 'en', label: ('stories.field.langEn' | transloco) },
        ]"
      />
    </tc-field>
    <tc-field [label]="'stories.field.offlineLabel' | transloco">
      <input tcInput type="text" name="offline" value="geeera/team-console" disabled />
    </tc-field>
    <tc-field [label]="'stories.field.searchLabel' | transloco" [hint]="'stories.field.searchHint' | transloco" [required]="false" [optionalHint]="false">
      <input tcInput type="search" name="search" placeholder="geeera/team-console" />
    </tc-field>
    <tc-field [label]="'stories.field.repoLabel' | transloco" labelHidden [optionalHint]="false">
      <input tcInput type="text" name="label-hidden" value="geeera/team-console" />
    </tc-field>
  </form>
`;

/* Only one input can hold the focus, so this story draws the shared edge of controls.css (#1642) on all of them. */
const focused = `
  <style>
    .focused ::ng-deep :is(.tc-input, .tc-field-edge) {
      outline: var(--focus-w) solid var(--field-focus-edge);
      outline-offset: calc(var(--focus-w) * -1);
    }
  </style>
  <div class="focused" style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); max-width: var(--dialog-max-w)">
    <tc-field [label]="'stories.field.repoLabel' | transloco">
      <input tcInput type="text" name="focus-text" value="geeera/team-console" />
    </tc-field>
    <tc-field [label]="'stories.field.repoLabel' | transloco" [error]="'stories.field.repoInvalidError' | transloco">
      <input tcInput type="text" name="focus-invalid" value="team console" />
    </tc-field>
    <tc-field [label]="'stories.field.reasonLabel' | transloco">
      <textarea tcInput name="focus-reason" rows="2"></textarea>
    </tc-field>
    <tc-select value="ru" [options]="[{ value: 'ru', label: ('stories.field.langRu' | transloco) }]" />
    <tc-number-input />
    <tc-search-field />
    <tc-time-field />
    <tc-date-picker />
  </div>
`;

const meta: Meta<Field> = {
  title: 'Kit/Field',
  component: Field,
  decorators: [
    moduleMetadata({
      imports: [DatePicker, Field, FieldControl, NumberInput, SearchField, Select, TimeField, TranslocoPipe],
    }),
  ],
  argTypes: { required: { control: 'boolean' } },
  args: { required: true },
  render: (args) => ({
    props: args,
    template: `
      <tc-field [label]="'stories.field.repoLabel' | transloco" [hint]="'stories.field.repoHint' | transloco" [required]="required" style="max-width: var(--dialog-max-w)">
        <input tcInput type="text" name="repo" placeholder="geeera/team-console" />
      </tc-field>
    `,
  }),
};

export default meta;
type Story = StoryObj<Field>;

export const Playground: Story = {};
export const States: Story = { render: () => ({ template: form }) };
export const Dark: Story = { ...darkTheme, render: () => ({ template: form }) };
export const ReducedMotion: Story = { ...reducedMotion, render: () => ({ template: form }) };
export const Phone: Story = { ...phoneViewport, render: () => ({ template: form }) };
export const Focused: Story = { render: () => ({ template: focused }) };
export const FocusedDark: Story = { ...darkTheme, render: () => ({ template: focused }) };
