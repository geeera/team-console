import { Component, computed, input, signal } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Segment, SegmentedRadio } from './segmented';

/** #107's kind picker: three segments on a track, the chosen one raised; the hint follows the chosen value. */
@Component({
  selector: 'tc-story-segmented',
  imports: [Segment, SegmentedRadio, TranslocoPipe],
  template: `
    <fieldset
      tc-segmented
      style="max-width: var(--dialog-max-w)"
      [legend]="'stories.segmented.kind' | transloco"
      [stackOnPhone]="stackOnPhone()"
      [wrap]="wrap()"
      [off]="off()"
      [legendHidden]="legendHidden()"
      [attr.aria-busy]="off() ? 'true' : null"
    >
      @for (kind of kinds; track kind) {
        <label tc-segment>
          <input
            type="radio"
            name="story-kind"
            aria-describedby="story-kind-hint"
            [value]="kind"
            [checked]="kind === chosen()"
            [attr.aria-disabled]="off() ? 'true' : null"
            (change)="chosen.set(kind)"
          />
          {{ 'stories.segmented.' + kind | transloco }}
        </label>
      }
      <p tc-segmented-hint id="story-kind-hint">{{ hintKey() | transloco }}</p>
    </fieldset>
  `,
})
class SegmentedStory {
  readonly stackOnPhone = input(false);
  readonly wrap = input(false);
  readonly off = input(false);
  readonly legendHidden = input(false);
  protected readonly kinds = ['feature', 'bug', 'chore'] as const;
  protected readonly chosen = signal<(typeof this.kinds)[number]>('feature');
  protected readonly hintKey = computed(() => `stories.segmented.${this.chosen()}Hint`);
}

/** A segment that cannot be chosen yet (e.g. a kind the current plan tier does not allow). */
@Component({
  selector: 'tc-story-segmented-disabled',
  imports: [Segment, SegmentedRadio, TranslocoPipe],
  template: `
    <fieldset
      tc-segmented
      style="max-width: var(--dialog-max-w)"
      [legend]="'stories.segmented.kind' | transloco"
    >
      <label tc-segment>
        <input type="radio" name="story-kind-disabled" value="feature" checked />
        {{ 'stories.segmented.feature' | transloco }}
      </label>
      <label tc-segment>
        <input type="radio" name="story-kind-disabled" value="bug" disabled />
        {{ 'stories.segmented.bug' | transloco }}
      </label>
      <label tc-segment>
        <input type="radio" name="story-kind-disabled" value="chore" disabled />
        {{ 'stories.segmented.chore' | transloco }}
      </label>
    </fieldset>
  `,
})
class SegmentedDisabledStory {}

/**
 * #1145 F-G7: the team presets, whose names truncated on an iPhone («Рекомендуемо…»). A value is never cut: on the
 * phone each segment is as wide as its words, and the group stacks once they no longer fit. The names are the
 * product's own, so a longer locale (de, pl) shows the stacking by itself.
 */
@Component({
  selector: 'tc-story-segmented-presets',
  imports: [Segment, SegmentedRadio, TranslocoPipe],
  template: `
    <fieldset tc-segmented [legend]="'teamConfig.preset.legend' | transloco">
      @for (preset of presets; track preset) {
        <label tc-segment>
          <input type="radio" name="story-preset" [value]="preset" [checked]="preset === 'recommended'" />
          {{ 'teamConfig.preset.' + preset | transloco }}
        </label>
      }
    </fieldset>
  `,
})
class SegmentedPresetsStory {
  protected readonly presets = ['economy', 'recommended', 'max'] as const;
}

const meta: Meta<SegmentedRadio> = {
  title: 'Kit/SegmentedRadio',
  component: SegmentedRadio,
  decorators: [moduleMetadata({ imports: [SegmentedStory, SegmentedDisabledStory, SegmentedPresetsStory] })],
  render: () => ({ template: '<tc-story-segmented />' }),
};

export default meta;
type Story = StoryObj<SegmentedRadio>;

export const Kind: Story = {};
export const Dark: Story = { ...darkTheme };
export const ReducedMotion: Story = { ...reducedMotion };
export const Phone: Story = { ...phoneViewport };
/** #688: on the phone the segments stack into one column instead of truncating their words. */
export const StackedOnPhone: Story = {
  ...phoneViewport,
  render: () => ({ template: '<tc-story-segmented [stackOnPhone]="true" />' }),
};
/** #782: a long list (one value per language) breaks into rows of equal cells beyond the phone. */
export const Wrapped: Story = {
  render: () => ({ template: '<tc-story-segmented [wrap]="true" />' }),
};
export const Disabled: Story = { render: () => ({ template: '<tc-story-segmented-disabled />' }) };
/** #1222: busy while the choice is saved — still focusable, a click changes nothing. */
export const Off: Story = { render: () => ({ template: '<tc-story-segmented [off]="true" />' }) };
/** #1423 O8: a view switch in a toolbar row; the legend is read, not shown. */
export const LegendHidden: Story = {
  render: () => ({ template: '<tc-story-segmented [legendHidden]="true" />' }),
};
/** #1145 T5: raised paper on a sunken track in «Пульт», day and night. */
export const PultDay: Story = { ...pultDay };
export const PultNight: Story = { ...pultNight };
const presets = () => ({ template: '<tc-story-segmented-presets />' });
export const LongValues: Story = { render: presets };
export const LongValuesPhone: Story = { ...phoneViewport, render: presets };
export const LongValuesPhonePultNight: Story = {
  globals: { ...phoneViewport.globals, ...pultNight.globals },
  render: presets,
};
/** In German the three names do not fit side by side at 390 px, so the group stacks. */
export const LongValuesPhoneGerman: Story = {
  globals: { ...phoneViewport.globals, lang: 'de' },
  render: presets,
};
