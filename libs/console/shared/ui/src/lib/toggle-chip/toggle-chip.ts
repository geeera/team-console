import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  forwardRef,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { NG_VALUE_ACCESSOR, type ControlValueAccessor } from '@angular/forms';
import { Icon } from '../icon/icon';
import { Menu, type MenuSpec } from '../menu/menu';

/**
 * A filter chip (#1423 S3): a pill-shaped `button` for a filter bar that is either **pressed** on and off
 * (`aria-pressed`, a boolean through `[(pressed)]` or `ControlValueAccessor`) or, given a `menu`, opens the kit
 * `Menu` beside itself and reports the picked item (`picked`) — a popover on a Mac, a bottom sheet on the phone,
 * like `PickerButton`. The caller keeps the chip's `pressed` look while a menu filter is active and puts the count
 * of what it filters in `count`. The words are projected; an icon may go in front of them.
 *
 * `off` (after `Button`/`Switch`'s rule, #107) is unavailable with a reason: focusable, `aria-disabled`, ignores
 * the click; the caller points `aria-describedby` at the reason.
 *
 * ```html
 * <div tc-toggle-chip-group [attr.aria-label]="t('decisions.filters')">
 *   <button tc-toggle-chip type="button" [(pressed)]="onlyMine">{{ t('decisions.mine') }}</button>
 *   <button tc-toggle-chip type="button" [menu]="projectMenu()" [pressed]="project() !== null" [count]="'2'"
 *     (picked)="project.set($event)">{{ t('decisions.project') }}</button>
 * </div>
 * ```
 */
@Component({
  selector: 'button[tc-toggle-chip]',
  imports: [Icon],
  template: `
    <ng-content />
    @if (count() !== '') {
      <span class="tc-toggle-chip__count">{{ count() }}</span>
    }
    @if (menu() !== null) {
      <tc-icon class="tc-toggle-chip__chevron" name="chevron-down" size="sm" />
    }
  `,
  styleUrls: ['../chip-pill/chip-pill.css', './toggle-chip.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => ToggleChip), multi: true }],
  host: {
    class: 'tc-toggle-chip tc-chip-pill',
    type: 'button',
    '[class.tc-toggle-chip--on]': 'pressed()',
    '[class.tc-chip-pill--on]': 'pressed()',
    '[attr.aria-pressed]': 'menu() === null ? (pressed() ? "true" : "false") : null',
    '[attr.aria-haspopup]': 'menu() === null ? null : "menu"',
    '[attr.aria-expanded]': 'menu() === null ? null : (isOpen() ? "true" : "false")',
    '[attr.aria-disabled]': 'off() ? "true" : null',
    '[disabled]': 'formDisabled()',
    '(click)': 'onClick($event)',
  },
})
export class ToggleChip implements ControlValueAccessor {
  /** On: the filter applies. Two-way, and also the form value. */
  readonly pressed = model(false);
  /** A menu of values to pick from instead of toggling; the chip then says it opens a menu. */
  readonly menu = input<MenuSpec | null>(null);
  /** How many things the filter holds («2»), formatted by the caller; part of the chip's accessible name. */
  readonly count = input('');
  /** Unavailable with a reason the caller shows; stays focusable. */
  readonly off = input(false, { transform: booleanAttribute });

  /** The id of the menu item picked. */
  readonly picked = output<string>();

  private readonly host = inject<ElementRef<HTMLButtonElement>>(ElementRef);
  private readonly menus = inject(Menu);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly isOpen = signal(false);
  protected readonly formDisabled = signal(false);
  private readonly isInert = computed(() => this.off() || this.formDisabled());

  private onChange: (value: boolean) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  writeValue(value: unknown): void {
    this.pressed.set(value === true);
  }

  registerOnChange(fn: (value: boolean) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.formDisabled.set(isDisabled);
  }

  protected onClick(event: Event): void {
    if (this.isInert()) {
      event.preventDefault();
      return;
    }
    const menu = this.menu();
    if (menu !== null) {
      void this.openMenu(menu);
      return;
    }
    const next = !this.pressed();
    this.pressed.set(next);
    this.onChange(next);
    this.onTouched();
  }

  private async openMenu(spec: MenuSpec): Promise<void> {
    if (this.isOpen()) {
      return;
    }
    this.isOpen.set(true);
    try {
      const id = await this.menus.open(this.host.nativeElement, spec, this.destroyRef);
      if (id !== null) {
        this.picked.emit(id);
      }
    } finally {
      this.isOpen.set(false);
      this.onTouched();
    }
  }
}

/** A row of filter chips that wraps, one chip gap apart; the caller names it (`aria-label`). */
@Component({
  selector: '[tc-toggle-chip-group]',
  template: `<ng-content />`,
  styleUrl: './toggle-chip-group.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-toggle-chip-group', role: 'group' },
})
export class ToggleChipGroup {}
