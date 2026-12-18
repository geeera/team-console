import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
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
          <button tc-action-chip (click)="picked.set(t(key))">{{ t(key) }}</button>
        }
      </div>
      <p style="margin: 0; font-size: var(--fs-sm); color: var(--text-2)">
        {{ t('stories.actionChip.picked', { value: picked() }) }}
      </p>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ActionChipStory {
  private readonly transloco = inject(TranslocoService);
  protected readonly keys = KEYS;
  protected readonly picked = signal('—');

  protected t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}

const meta: Meta = {
  title: 'Kit/ActionChip',
  decorators: [moduleMetadata({ imports: [ActionChipStory] })],
  render: () => ({ template: `<tc-story-action-chip />` }),
};

export default meta;
type Story = StoryObj;

export const Suggestions: Story = {};
export const Dark: Story = { ...darkTheme };
export const PultDay: Story = { ...pultDay };
export const PultNight: Story = { ...pultNight };
/** On the phone every chip is 44 px high and a long one wraps inside its pill. */
export const Phone: Story = { ...phoneViewport };
