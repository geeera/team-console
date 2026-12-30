import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { TranslocoService } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Button, IconButton } from '../button/button';
import { Icon } from '../icon/icon';
import { ActionBar, ActionBarItem } from './action-bar';

type Width = 'full' | 'pane' | 'measure';

/** A page header (#1423 O8): the title left, the actions right on one row; what does not fit goes into «Ещё». */
@Component({
  selector: 'tc-story-action-bar',
  imports: [ActionBar, ActionBarItem, Button, Icon, IconButton],
  template: `
    <div
      [style.max-width]="width() === 'full' ? null : width() === 'pane' ? 'var(--pane-w)' : 'var(--measure)'"
      style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3)"
    >
      <header style="display: flex; align-items: center; gap: var(--space-3)">
        <h2 style="margin: 0; font: var(--type-section-title)">{{ t('stories.actionBar.title') }}</h2>
        <tc-action-bar
          [collapse]="collapse()"
          [compact]="compact()"
          [foldPinned]="steady()"
          [row]="steady() ? 'story' : undefined"
        >
          @if (late()) {
            <button
              tc-icon-button
              type="button"
              [tcAction]="t('stories.actionBar.share')"
              tcActionIcon="link"
              [tcActionAttention]="t('stories.actionBar.shareAttention')"
              [attr.aria-label]="t('stories.actionBar.share')"
              (click)="press('share')"
            >
              <tc-icon name="link" size="lg" />
            </button>
          }
          <button
            tc-button
            variant="quiet"
            type="button"
            [tcAction]="t('stories.actionBar.export')"
            tcActionIcon="share"
            (click)="press('export')"
          >
            <tc-icon name="share" size="sm" />
            {{ t('stories.actionBar.export') }}
          </button>
          <button
            tc-button
            type="button"
            [tcAction]="t('stories.actionBar.share')"
            tcActionIcon="link"
            [tcActionAttention]="attention() ? t('stories.actionBar.shareAttention') : null"
            (click)="press('share')"
          >
            <tc-icon name="link" size="sm" />
            {{ t('stories.actionBar.share') }}
          </button>
          <button
            tc-button
            type="button"
            [tcAction]="t('stories.actionBar.duplicate')"
            tcActionIcon="copy"
            (click)="press('duplicate')"
          >
            <tc-icon name="copy" size="sm" />
            {{ t('stories.actionBar.duplicate') }}
          </button>
          <button
            tc-button
            variant="primary"
            type="button"
            [tcAction]="t('stories.actionBar.create')"
            tcActionPinned
            (click)="press('create')"
          >
            <tc-icon name="plus" size="sm" />
            {{ t('stories.actionBar.create') }}
          </button>
        </tc-action-bar>
      </header>
      <p style="margin: 0; font-size: var(--fs-sm); color: var(--text-2)" role="status">
        {{
          pressed() === null
            ? ''
            : t('stories.actionBar.pressed', { action: t('stories.actionBar.' + pressed()) })
        }}
      </p>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ActionBarStory {
  readonly width = input<Width>('full');
  readonly collapse = input(true);
  readonly compact = input(false);
  readonly attention = input(false);
  readonly steady = input(false);
  readonly late = input(false);

  private readonly transloco = inject(TranslocoService);
  protected readonly pressed = signal<string | null>(null);

  protected press(action: string): void {
    this.pressed.set(action);
  }

  protected t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}

interface StoryArgs {
  readonly width: Width;
  readonly collapse: boolean;
  readonly compact: boolean;
  readonly attention: boolean;
  readonly steady: boolean;
  readonly late: boolean;
}

const meta: Meta<StoryArgs> = {
  title: 'Kit/ActionBar',
  decorators: [moduleMetadata({ imports: [ActionBarStory] })],
  args: { width: 'full', collapse: true, compact: false, attention: false, steady: false, late: false },
  argTypes: { width: { control: 'inline-radio', options: ['full', 'pane', 'measure'] } },
  render: (args) => ({
    props: args,
    template: `<tc-story-action-bar [width]="width" [collapse]="collapse" [compact]="compact" [attention]="attention" [steady]="steady" [late]="late" />`,
  }),
};

export default meta;
type Story = StoryObj<StoryArgs>;

/** Room for every action: one row, no «Ещё». */
export const AllFit: Story = {};
/** A narrower header: the first actions move into «Ещё»; «Создать» is pinned and stays. */
export const Collapsed: Story = { args: { width: 'pane' } };
export const SomeCollapsed: Story = { args: { width: 'measure' } };
/** `collapse=false`, the phone's pattern: the actions wrap onto a second row instead. */
export const Wrapping: Story = { args: { width: 'pane', collapse: false } };
export const Dark: Story = { ...darkTheme, args: { width: 'pane' } };
export const PultDay: Story = { ...pultDay, args: { width: 'pane' } };
export const PultNight: Story = { ...pultNight, args: { width: 'pane' } };
/** On the phone «Ещё» opens a bottom sheet. */
export const Phone: Story = { ...phoneViewport };
/** #1423 S8: `compact`, the phone top bar's «Ещё» as an icon button beside icon actions. */
export const Compact: Story = { ...phoneViewport, args: { width: 'pane', compact: true } };
/**
 * #1423 S9b: a folded action with something to say (`tcActionAttention`): a dot on the compact «Ещё», and its name
 * says why.
 */
export const CompactAttention: Story = {
  ...phoneViewport,
  args: { width: 'pane', compact: true, attention: true },
};
/** #1733: a bar with a `row`. Switch `late` on: the action that arrives moves none that is there already. */
export const Steady: Story = {
  ...phoneViewport,
  args: { width: 'pane', compact: true, steady: true },
};
export const ReducedMotion: Story = { ...reducedMotion, args: { width: 'pane' } };
