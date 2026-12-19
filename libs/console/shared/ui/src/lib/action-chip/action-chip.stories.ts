import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { TranslocoService } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight } from '../../../.storybook/stories';
import { ToggleChipGroup } from '../toggle-chip/toggle-chip';
import { ActionChip } from './action-chip';

const KEYS = ['stories.actionChip.one', 'stories.actionChip.two', 'stories.actionChip.three'] as const;

/** Suggested first messages over an empty chat (#1532): each chip hands its words to the caller. */
@Component({
  selector: 'tc-story-action-chip',
  imports: [ActionChip, ToggleChipGroup],
  template: `
    <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3)">
      <div tc-toggle-chip-group [attr.aria-label]="t('stories.actionChip.group')">
        @for (key of keys; track key) {
          <button
            tc-action-chip
            [off]="off()"
            [attr.aria-describedby]="off() ? 'story-action-chip-why' : null"
            (action)="picked.set(t(key))"
          >
            {{ t(key) }}
          </button>
        }
      </div>
      @if (off()) {
        <p id="story-action-chip-why" style="margin: 0; font: var(--type-meta); color: var(--text-2)">
          {{ t('stories.actionChip.offWhy') }}
        </p>
      }
      <p style="margin: 0; font-size: var(--fs-sm); color: var(--text-2)">
        {{ t('stories.actionChip.picked', { value: picked() }) }}
      </p>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ActionChipStory {
  readonly off = input(false);
  private readonly transloco = inject(TranslocoService);
  protected readonly keys = KEYS;
  protected readonly picked = signal('—');

  protected t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}

interface StoryArgs {
  readonly off: boolean;
}

const meta: Meta<StoryArgs> = {
  title: 'Kit/ActionChip',
  decorators: [moduleMetadata({ imports: [ActionChipStory] })],
  args: { off: false },
  render: (args) => ({ props: args, template: `<tc-story-action-chip [off]="off" />` }),
};

export default meta;
type Story = StoryObj<StoryArgs>;

export const Suggestions: Story = {};
/** #1532, #1536: off while the owner's own draft is in the composer — focusable, `aria-disabled`, reason named. */
export const Off: Story = { args: { off: true } };
export const Dark: Story = { ...darkTheme };
export const PultDay: Story = { ...pultDay };
export const PultNight: Story = { ...pultNight };
/** On the phone every chip is 44 px high and a long one wraps inside its pill. */
export const Phone: Story = { ...phoneViewport };
