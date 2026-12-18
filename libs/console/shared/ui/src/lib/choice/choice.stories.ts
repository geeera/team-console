import { TranslocoPipe } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Chip } from '../chip/chip';
import { Choice, ChoiceGroup } from './choice';

const options = ['hour', 'morning', 'week', 'forever'];

const both = (disabled: boolean) => `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); max-width: var(--dialog-max-w)">
    <fieldset tc-choice-group [legend]="'stories.choice.when' | transloco">
      ${options
        .map(
          (value, index) => `
        <label tc-choice>
          <input type="radio" name="when" value="${value}"${index === 1 ? ' checked' : ''}${disabled ? ' disabled' : ''} />
          {{ 'stories.choice.${value}' | transloco }}
        </label>`,
        )
        .join('')}
    </fieldset>
    <label tc-choice>
      <input type="checkbox" checked aria-describedby="story-urgent-hint"${disabled ? ' disabled' : ''} />
      {{ 'stories.choice.urgent' | transloco }}
      <small tc-choice-hint id="story-urgent-hint">{{ 'stories.choice.urgentHint' | transloco }}</small>
    </label>
  </div>
`;

const meta: Meta<ChoiceGroup> = {
  title: 'Kit/Choice',
  component: ChoiceGroup,
  decorators: [moduleMetadata({ imports: [Choice, ChoiceGroup, TranslocoPipe] })],
  render: () => ({ template: both(false) }),
};

export default meta;
type Story = StoryObj<ChoiceGroup>;

export const RadiosAndCheckbox: Story = {};
/** #1145 X9: under a heading with the same words, the legend is for screen readers only. */
export const LegendUnderHeading: Story = {
  render: () => ({
    template: `
      <section style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); max-width: var(--dialog-max-w)">
        <h3 style="margin: 0; font: var(--type-card-title)">{{ 'stories.choice.when' | transloco }}</h3>
        <fieldset tc-choice-group legendHidden [legend]="'stories.choice.when' | transloco">
          <label tc-choice><input type="radio" name="when-hidden" value="hour" checked />{{ 'stories.choice.hour' | transloco }}</label>
          <label tc-choice><input type="radio" name="when-hidden" value="week" />{{ 'stories.choice.week' | transloco }}</label>
        </fieldset>
      </section>
    `,
  }),
};
export const Disabled: Story = { render: () => ({ template: both(true) }) };
export const Dark: Story = { ...darkTheme, render: () => ({ template: both(false) }) };
export const PultDay: Story = { ...pultDay, render: () => ({ template: both(false) }) };
export const PultNight: Story = { ...pultNight, render: () => ({ template: both(false) }) };
export const Phone: Story = { ...phoneViewport, render: () => ({ template: both(false) }) };
export const ReducedMotion: Story = { ...reducedMotion, render: () => ({ template: both(false) }) };

/**
 * #1423: the kit draws the glyph, so a checkbox has the two states the browser's own never showed well — the
 * indeterminate bar («2 of 3 ticked», set from code as the property is not an attribute) and the invalid edge of a
 * required tick left empty (`aria-invalid`, as TickConfirmSheet sets it). The empty glyphs, an unchecked box and an
 * unpicked radio that can be pressed, stand beside them (#1423 S9b).
 */
const glyphStates = `
  <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); max-width: var(--dialog-max-w)">
    <label tc-choice>
      <input type="checkbox" data-story-indeterminate aria-describedby="story-all-hint" />
      {{ 'stories.choice.all' | transloco }}
      <small tc-choice-hint id="story-all-hint">{{ 'stories.choice.allHint' | transloco }}</small>
    </label>
    <label tc-choice>
      <input type="checkbox" aria-invalid="true" aria-describedby="story-consent-missing" />
      {{ 'stories.choice.consent' | transloco }}
      <small tc-choice-hint id="story-consent-missing" style="color: var(--danger-text)">{{ 'stories.choice.consentMissing' | transloco }}</small>
    </label>
    <label tc-choice>
      <input type="checkbox" />
      {{ 'stories.choice.urgent' | transloco }}
    </label>
    <label tc-choice>
      <input type="radio" name="story-glyph-open" />
      {{ 'stories.choice.hour' | transloco }}
    </label>
    <label tc-choice>
      <input type="checkbox" checked disabled />
      {{ 'stories.choice.urgent' | transloco }}
    </label>
    <label tc-choice>
      <input type="radio" name="story-glyph" checked disabled />
      {{ 'stories.choice.hour' | transloco }}
    </label>
  </div>
`;
const markIndeterminate = async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
  const box = canvasElement.querySelector<HTMLInputElement>('[data-story-indeterminate]');
  if (box !== null) {
    box.indeterminate = true;
  }
};
export const GlyphStates: Story = { render: () => ({ template: glyphStates }), play: markIndeterminate };
export const GlyphStatesDark: Story = {
  ...darkTheme,
  render: () => ({ template: glyphStates }),
  play: markIndeterminate,
};
export const GlyphStatesPultNight: Story = {
  ...pultNight,
  render: () => ({ template: glyphStates }),
  play: markIndeterminate,
};

/** #107: an option unavailable with its reason — focusable, read with the reason, never checked, readable (AA). */
const offWithReason = `
  <fieldset tc-choice-group style="max-width: var(--dialog-max-w)" [legend]="'stories.choice.sprint' | transloco">
    <label tc-choice off>
      <input type="radio" name="sprint" value="current" aria-describedby="story-current-why" />
      <span>{{ 'stories.choice.current' | transloco }} <tc-chip>{{ 'stories.choice.frozen' | transloco }}</tc-chip></span>
      <small tc-choice-hint id="story-current-why">{{ 'stories.choice.currentOff' | transloco }}</small>
    </label>
    <label tc-choice>
      <input type="radio" name="sprint" value="next" checked aria-describedby="story-next-hint" />
      {{ 'stories.choice.next' | transloco }}
      <small tc-choice-hint id="story-next-hint">{{ 'stories.choice.nextHint' | transloco }}</small>
    </label>
    <label tc-choice>
      <input type="radio" name="sprint" value="backlog" aria-describedby="story-backlog-hint" />
      {{ 'stories.choice.backlog' | transloco }}
      <small tc-choice-hint id="story-backlog-hint">{{ 'stories.choice.backlogHint' | transloco }}</small>
    </label>
  </fieldset>
`;
const withChip = moduleMetadata({ imports: [Chip] });
export const OffWithReason: Story = { decorators: [withChip], render: () => ({ template: offWithReason }) };
export const OffWithReasonDark: Story = {
  ...darkTheme,
  decorators: [withChip],
  render: () => ({ template: offWithReason }),
};
