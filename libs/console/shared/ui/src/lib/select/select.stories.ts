import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { expect, userEvent, waitFor } from 'storybook/test';
import { darkTheme, phoneViewport, pultDay, pultNight, reducedMotion } from '../../../.storybook/stories';
import { Field } from '../field/field';
import { Select, type SelectGroup, type SelectOption } from './select';

type Variant = 'kinds' | 'runners' | 'timezones';

const KINDS = ['slot-pm', 'slot-dev', 'slot-qa', 'burn', 'audit', 'review', 'digest'] as const;

/** The zone LongList opens on: a name every runtime lists (Chromium still says `Europe/Kiev`, not `Europe/Kyiv`). */
const LONG_LIST_ZONE = 'Europe/Berlin';

/**
 * A long list: every IANA zone the runtime knows (hundreds), as the schedule's time-zone field shows — with the chosen
 * zone kept even when the runtime lists it by another name, as `timezonesWith` does there.
 */
function timezones(): readonly SelectOption[] {
  const listed =
    'supportedValuesOf' in Intl
      ? (Intl as unknown as { supportedValuesOf(key: string): string[] }).supportedValuesOf('timeZone')
      : [];
  const zones = listed.includes(LONG_LIST_ZONE) ? listed : [LONG_LIST_ZONE, ...listed];
  return zones.map((zone) => ({ value: zone, label: zone }));
}

@Component({
  selector: 'tc-story-select',
  imports: [Field, FormsModule, Select, TranslocoPipe],
  template: `
    <div
      style="display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); max-width: var(--dialog-max-w)"
    >
      <tc-field
        [label]="fieldLabel()"
        [hint]="variant() === 'kinds' ? ('stories.select.hint' | transloco) : ''"
        [error]="invalid() ? ('stories.select.error' | transloco) : ''"
        required
      >
        <tc-select
          [options]="options()"
          [groups]="groups()"
          [placeholder]="'stories.select.placeholder' | transloco"
          [disabled]="disabled()"
          [ngModel]="value()"
          (ngModelChange)="value.set($event)"
        />
      </tc-field>
      <p style="margin: 0; font-size: var(--fs-sm); color: var(--text-2)">
        {{ 'stories.select.picked' | transloco: { value: value() ?? ('stories.select.none' | transloco) } }}
      </p>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class SelectStory {
  private readonly transloco = inject(TranslocoService);

  readonly variant = input<Variant>('kinds');
  readonly initial = input<string | null>('slot-dev');
  readonly disabled = input(false);
  readonly invalid = input(false);
  /** A kind that cannot be picked now (the role is switched off). */
  readonly disabledKind = input<string | null>(null);

  readonly value = linkedSignal<string | null>(() => this.initial());

  protected readonly fieldLabel = computed(() => {
    const key = { kinds: 'label', runners: 'runnerLabel', timezones: 'timezoneLabel' }[this.variant()];
    return this.transloco.translate(`stories.select.${key}`);
  });

  protected readonly options = computed((): readonly SelectOption[] => {
    switch (this.variant()) {
      case 'kinds':
        return KINDS.map((kind) => ({
          value: kind,
          label: this.transloco.translate(`jobs.kind.${kind}`),
          disabled: kind === this.disabledKind(),
          ...(kind === this.disabledKind()
            ? { hint: this.transloco.translate('stories.select.offHint') }
            : {}),
        }));
      case 'timezones':
        return timezones();
      case 'runners':
        return [];
    }
  });

  protected readonly groups = computed((): readonly SelectGroup[] | null =>
    this.variant() === 'runners'
      ? [
          {
            label: this.transloco.translate('stories.select.groupLive'),
            options: [
              { value: 'mac', label: 'Mac mini', hint: 'darwin/arm64' },
              { value: 'vps', label: 'VPS', hint: 'linux/amd64' },
            ],
          },
          {
            label: this.transloco.translate('stories.select.groupOffline'),
            options: [{ value: 'old-mac', label: 'Old Mac', disabled: true }],
          },
        ]
      : null,
  );
}

/**
 * A filter bar (#1423 S9a, UX audit E2): chip selects in one wrapping row, the way Decisions, Analytics and Runners use
 * them. The «all» option shows short («Все»); a chip set to anything else takes the active look.
 */
@Component({
  selector: 'tc-story-select-chips',
  imports: [Select],
  template: `
    <div
      role="group"
      [attr.aria-label]="label('label')"
      style="display: flex; flex-wrap: wrap; gap: var(--space-2); max-width: var(--dialog-max-w)"
    >
      <tc-select
        appearance="chip"
        [label]="label('runnerLabel')"
        [options]="runners()"
        [value]="runner()"
        [on]="runner() !== ''"
        (valueChange)="runner.set($event)"
      />
      <tc-select
        appearance="chip"
        [label]="label('label')"
        [options]="kinds()"
        [value]="kind()"
        [on]="kind() !== ''"
        (valueChange)="kind.set($event)"
      />
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class SelectChipsStory {
  private readonly transloco = inject(TranslocoService);

  readonly initialKind = input('');
  readonly runner = linkedSignal(() => '');
  readonly kind = linkedSignal(() => this.initialKind());

  protected label(key: string): string {
    return this.transloco.translate(`stories.select.${key}`);
  }

  private all(): SelectOption {
    return {
      value: '',
      label: this.transloco.translate('stories.select.none'),
      short: this.transloco.translate('ui.select.all'),
    };
  }

  protected readonly runners = computed((): readonly SelectOption[] => [
    this.all(),
    { value: 'mac', label: 'Mac mini' },
    { value: 'vps', label: 'VPS' },
  ]);

  protected readonly kinds = computed((): readonly SelectOption[] => [
    this.all(),
    ...KINDS.map((kind) => ({ value: kind, label: this.transloco.translate(`jobs.kind.${kind}`) })),
  ]);
}

const meta: Meta<SelectStory> = {
  title: 'Kit/Select',
  component: SelectStory,
  argTypes: {
    variant: { control: 'inline-radio', options: ['kinds', 'runners', 'timezones'] },
    initial: { control: 'text' },
    disabled: { control: 'boolean' },
    invalid: { control: 'boolean' },
    disabledKind: { control: 'text' },
  },
};

export default meta;
type Story = StoryObj<SelectStory>;

const opened = async (): Promise<void> => {
  await userEvent.click(document.querySelector('[role="combobox"]') as HTMLElement);
  await waitFor(() => expect(document.querySelector('[role="listbox"]')).not.toBeNull());
};

export const Default: Story = {};

export const Placeholder: Story = { args: { initial: null } };

export const Open: Story = { play: opened };

export const Disabled: Story = { args: { disabled: true } };

export const DisabledOption: Story = { args: { disabledKind: 'slot-qa' }, play: opened };

export const Invalid: Story = { args: { initial: null, invalid: true } };

export const LongList: Story = { args: { variant: 'timezones', initial: LONG_LIST_ZONE }, play: opened };

export const Groups: Story = { args: { variant: 'runners', initial: 'vps' }, play: opened };

export const KeyboardTypeAhead: Story = {
  play: async () => {
    await opened();
    await userEvent.keyboard('с');
  },
};

export const Phone: Story = { ...phoneViewport, play: opened };
export const PhoneField: Story = { ...phoneViewport };
export const English: Story = { globals: { lang: 'en' }, play: opened };
export const Dark: Story = { ...darkTheme, play: opened };
export const ReducedMotion: Story = { ...reducedMotion, play: opened };
export const PultDay: Story = { ...pultDay, play: opened };
export const PultNight: Story = { ...pultNight, play: opened };

/** #1423 S9a: chip selects in a filter bar; the second one set, so it shows the active look. */
export const FilterChips: StoryObj<SelectChipsStory> = {
  decorators: [moduleMetadata({ imports: [SelectChipsStory] })],
  args: { initialKind: 'slot-dev' },
  render: (args) => ({ props: args, template: '<tc-story-select-chips [initialKind]="initialKind" />' }),
};
export const FilterChipsOpen: StoryObj<SelectChipsStory> = {
  ...FilterChips,
  play: async () => {
    await userEvent.click(document.querySelectorAll('[role="combobox"]')[1] as HTMLElement);
    await waitFor(() => expect(document.querySelector('[role="listbox"]')).not.toBeNull());
  },
};
/** On the phone the chips wrap and the list opens as a bottom sheet. */
export const FilterChipsPhone: StoryObj<SelectChipsStory> = { ...FilterChips, ...phoneViewport };
export const FilterChipsDark: StoryObj<SelectChipsStory> = { ...FilterChips, ...darkTheme };
export const FilterChipsPultNight: StoryObj<SelectChipsStory> = { ...FilterChips, ...pultNight };
