import { FormsModule } from '@angular/forms';
import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight } from '../../../.storybook/stories';
import { Card } from '../card/card';
import { Field, FieldControl } from '../field/field';
import { NumberInput } from '../number-input/number-input';
import { SectionIndex } from '../section-index/section-index';
import { SplitSection } from './split-section';

/**
 * #1423 S4a: a settings page in the wide frame. Each `tc-split-section` keeps its heading and lead in the
 * `--section-label-w` column from a 960 px container and stacks them below it; the short numbers inside sit in a
 * `.tc-field-grid` (`--field-w-short` columns, as many as fit), the long one spans the row. `whenNarrow="hide"` is the
 * section index of a long page: beside the sections on a Mac, gone on the phone.
 */
const styles = `
  .demo__title { margin: 0; font: var(--type-section-title); }
  .demo__lead { margin: var(--space-2) 0 0; max-width: var(--measure); color: var(--text-2); font: var(--type-meta); }
  .demo__stack { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); }
`;

const numbers = `
  <div class="tc-field-grid">
    <tc-field [label]="'stories.numberInput.sessions' | transloco" [hint]="'stories.numberInput.sessionsHint' | transloco">
      <tc-number-input [min]="0" [max]="10" steppers [ngModel]="4" />
    </tc-field>
    <tc-field [label]="'stories.numberInput.share' | transloco">
      <tc-number-input [min]="0" [max]="100" suffix="%" [ngModel]="50" />
    </tc-field>
    <tc-field [label]="'stories.numberInput.offlineAfter' | transloco">
      <tc-number-input [min]="1" [suffix]="'stories.numberInput.minutes' | transloco" [ngModel]="10" />
    </tc-field>
    <tc-field class="tc-field-grid__wide" [label]="'stories.field.repoLabel' | transloco" [hint]="'stories.field.repoHint' | transloco">
      <input tcInput type="text" />
    </tc-field>
  </div>
`;

const section = (title: string): string => `
  <tc-split-section>
    <div tcSplitLabel>
      <h2 class="demo__title">{{ '${title}' | transloco }}</h2>
      <p class="demo__lead">{{ 'stories.card.body' | transloco }}</p>
    </div>
    <tc-card>${numbers}</tc-card>
  </tc-split-section>
`;

const meta: Meta = {
  title: 'Kit/Split section',
  decorators: [
    moduleMetadata({
      imports: [
        Card,
        Field,
        FieldControl,
        FormsModule,
        NumberInput,
        SectionIndex,
        SplitSection,
        TranslocoPipe,
      ],
    }),
  ],
  parameters: { layout: 'fullscreen' },
  render: () => ({
    template: `<main class="tc-page tc-page--wide">${section('stories.field.langLabel')}${section('stories.field.reasonLabel')}</main>`,
    styles: [styles],
  }),
};

export default meta;
type Story = StoryObj;

/** Label column beside the controls from a 960 px container; the field grid fills the control column. */
export const Sections: Story = {};

/**
 * A long page's section index (`tc-section-index`, #1423 S4b): sticky beside the sections, hidden once they stack; the
 * section being read is marked `aria-current`. A field's hint sits under its input, so the inputs stay in one row.
 */
export const Index: Story = {
  render: () => ({
    template: `
      <main class="tc-page tc-page--wide">
        <tc-split-section whenNarrow="hide" labelKind="index">
          <tc-section-index
            tcSplitLabel
            [label]="'stories.list.ariaProjects' | transloco"
            [items]="[
              { id: 'one', title: 'stories.field.langLabel' | transloco, summary: 'stories.card.body' | transloco },
              { id: 'two', title: 'stories.field.reasonLabel' | transloco }
            ]"
          />
          <div class="demo__stack">
            <tc-card id="one">${numbers}</tc-card>
            <tc-card id="two">${numbers}</tc-card>
          </div>
        </tc-split-section>
      </main>
    `,
    styles: [styles],
  }),
};

/** The field grid alone at a narrow width: one track per field. */
export const Phone: Story = { ...phoneViewport };
export const Dark: Story = { ...darkTheme };
export const PultDay: Story = { ...pultDay };
export const PultNight: Story = { ...pultNight };
