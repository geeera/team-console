import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { TranslocoService } from '@console/shared/i18n';
import type { Meta, StoryObj } from '@storybook/angular';
import { moduleMetadata } from '@storybook/angular';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Icon } from '../icon/icon';
import type { MenuSpec } from '../menu/menu';
import { ToggleChip, ToggleChipGroup } from './toggle-chip';

const PROJECTS = ['all', 'team-console', 'private-product'] as const;

/** The decisions filter bar on the phone (#1327): two on/off chips and one that opens a project menu. */
@Component({
  selector: 'tc-story-toggle-chip',
  imports: [ToggleChip, ToggleChipGroup, Icon],
  template: `
    <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3)">
      <div tc-toggle-chip-group [attr.aria-label]="t('stories.toggleChip.filters')">
        <button tc-toggle-chip type="button" [pressed]="mine()" (pressedChange)="mine.set($event)">
          {{ t('stories.toggleChip.mine') }}
        </button>
        <button tc-toggle-chip type="button" [pressed]="reversed()" (pressedChange)="reversed.set($event)">
          <tc-icon name="refresh" size="sm" />
          {{ t('stories.toggleChip.reversed') }}
        </button>
        <button
          tc-toggle-chip
          type="button"
          [menu]="projectMenu()"
          [pressed]="project() !== 'all'"
          [count]="project() === 'all' ? '' : '1'"
          (picked)="project.set($event)"
        >
          {{ t('stories.toggleChip.project') }}
        </button>
        <button
          tc-toggle-chip
          type="button"
          [off]="off()"
          aria-describedby="story-chip-why"
          [pressed]="false"
        >
          {{ t('stories.toggleChip.kind') }}
        </button>
      </div>
      @if (off()) {
        <p id="story-chip-why" style="margin: 0; font: var(--type-meta); color: var(--text-2)">
          {{ t('stories.toggleChip.offWhy') }}
        </p>
      }
      <p style="margin: 0; font-size: var(--fs-sm); color: var(--text-2)">
        {{ t('stories.toggleChip.picked', { value: mine() + ' · ' + reversed() + ' · ' + project() }) }}
      </p>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ToggleChipStory {
  readonly off = input(false);
  readonly initialProject = input<(typeof PROJECTS)[number]>('all');

  private readonly transloco = inject(TranslocoService);
  protected readonly mine = signal(true);
  protected readonly reversed = signal(false);
  protected readonly project = signal<string>('all');

  protected readonly projectMenu = computed<MenuSpec>(() => ({
    label: this.t('stories.toggleChip.pickProject'),
    radio: true,
    groups: [
      {
        items: PROJECTS.map((id) => ({
          id,
          label: id === 'all' ? this.t('stories.toggleChip.all') : id,
          checked: this.project() === id,
        })),
      },
    ],
  }));

  constructor() {
    queueMicrotask(() => this.project.set(this.initialProject()));
  }

  protected t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}

interface StoryArgs {
  readonly off: boolean;
  readonly initialProject: (typeof PROJECTS)[number];
}

const meta: Meta<StoryArgs> = {
  title: 'Kit/ToggleChip',
  decorators: [moduleMetadata({ imports: [ToggleChipStory] })],
  args: { off: false, initialProject: 'all' },
  argTypes: { initialProject: { control: 'inline-radio', options: [...PROJECTS] } },
  render: (args) => ({
    props: args,
    template: `<tc-story-toggle-chip [off]="off" [initialProject]="initialProject" />`,
  }),
};

export default meta;
type Story = StoryObj<StoryArgs>;

export const FilterBar: Story = {};
export const MenuFilterActive: Story = { args: { initialProject: 'team-console' } };
/** #107: a chip that cannot be used now keeps its place and says why. */
export const OffWithReason: Story = { args: { off: true } };
export const Dark: Story = { ...darkTheme, args: { initialProject: 'team-console' } };
export const PultDay: Story = { ...pultDay, args: { initialProject: 'team-console' } };
export const PultNight: Story = { ...pultNight, args: { initialProject: 'team-console' } };
/** On the phone the menu is a bottom sheet and every chip is 44 px high. */
export const Phone: Story = { ...phoneViewport };
export const ReducedMotion: Story = { ...reducedMotion };
