import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  forwardRef,
  HostAttributeToken,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NG_VALUE_ACCESSOR, type ControlValueAccessor } from '@angular/forms';
import { TranslocoPipe } from '@console/shared/i18n';
import { Subscription } from 'rxjs';
import { BREAKPOINTS } from '../../tokens/breakpoints';
import { Field } from '../field/field';
import { Icon } from '../icon/icon';
import { Sheet } from '../sheet/sheet';
import { flattenOptions, groupsOf, type SelectGroup, type SelectOption } from './select-options';
import { SelectPanel, type SelectPanelData } from './select-panel';

export type { SelectGroup, SelectOption } from './select-options';

let nextSelectId = 0;

/** `field`: the form control look; `chip`: a filter chip for a toolbar, «Проект: Все ▾» (#1423 S9a, UX audit E2). */
export type SelectAppearance = 'field' | 'chip';

/**
 * The kit's select (#1423, in place of every browser-native select): a button showing the chosen option (or the
 * placeholder) that opens a listbox — a popover under the button on the Mac, a bottom `Sheet` on the phone — after
 * the APG select-only combobox: `role="combobox"`, `aria-expanded`, `aria-controls`; ↑ ↓ Home End, type-ahead, Enter
 * or Space pick, Escape closes, a click outside closes, and focus comes back to the button either way.
 *
 * `appearance="chip"` draws it as a filter chip for a toolbar (#1423 S9a, UX audit E2): «label: value ▾» on a pill, the
 * label naming the control, so no `tc-field` around it; an option's `short` stands in for a long label there, and `on`
 * gives it the active look while the filter applies. The list it opens is the same, a sheet on the phone included.
 *
 * Works both ways the console binds a value: plain `[value]` + `(valueChange)`, and Angular forms (`ngModel`,
 * `formControl`) through `ControlValueAccessor`. Inside `tc-field` it takes the field's id, description and error, so
 * the field's `<label for>` names it; elsewhere `inputId`, `describedBy` and `invalid` say the same. `label` names
 * the listbox and the phone sheet; it falls back to the field's.
 *
 * ```html
 * <tc-field [label]="t('jobs.runNow.kind')" required>
 *   <tc-select data-testid="run-now-kind" [options]="kinds()" [value]="kind()" (valueChange)="kind.set($event)" />
 * </tc-field>
 * ```
 */
@Component({
  selector: 'tc-select',
  imports: [Icon, TranslocoPipe],
  templateUrl: './select.html',
  styleUrl: './select.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => Select), multi: true }],
  host: {
    class: 'tc-select',
    '[class.tc-select--disabled]': 'isDisabled()',
    '[class.tc-select--chip]': 'isChip()',
    '[class.tc-select--on]': 'isChip() && on()',
    // The test id moves to the button, which is what a spec presses, focuses and reads.
    '[attr.data-testid]': 'null',
    // Focusing the host focuses the button (a caller focusing «the first invalid field» by a selector); -1 keeps the
    // host itself out of the Tab order.
    tabindex: '-1',
    '(focus)': 'focus()',
  },
})
export class Select implements ControlValueAccessor {
  /** A flat list, or `groups` for options under headings (then `options` is ignored). */
  readonly options = input<readonly SelectOption[]>([]);
  readonly groups = input<readonly SelectGroup[] | null>(null);
  /** The chosen option's value; `null` (or a value no option has) shows the placeholder. */
  readonly value = input<string | null>(null);
  /** Already translated; shown while nothing is chosen. */
  readonly placeholder = input<string>('');
  /** Already translated: the listbox's name and the sheet's title. Falls back to the enclosing field's label. */
  readonly label = input<string>('');
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Outside `tc-field`: the button's id (for a `<label for>`), its description and whether the value is wrong. */
  readonly inputId = input<string | null>(null);
  readonly describedBy = input<string | null>(null);
  readonly invalid = input(false, { transform: booleanAttribute });
  readonly appearance = input<SelectAppearance>('field');
  /** A chip's active look: the filter it sets applies now. */
  readonly on = input(false, { transform: booleanAttribute });

  /** The option the owner picked (a different one than before, like a native `change`). */
  readonly valueChange = output<string>();

  protected readonly field = inject(Field, { optional: true });
  private readonly overlay = inject(Overlay);
  private readonly sheet = inject(Sheet);
  private readonly breakpoints = inject(BreakpointObserver);
  private readonly injector = inject(Injector);

  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  /** The host's static `data-testid`, moved to the button: what a spec presses, focuses and reads. */
  protected readonly testId = inject(new HostAttributeToken('data-testid'), { optional: true });

  private readonly id = `tc-select-${nextSelectId++}`;
  protected readonly listboxId = `${this.id}-listbox`;
  protected readonly chipLabelId = `${this.id}-chip-label`;

  protected readonly isOpen = signal(false);
  private readonly formDisabled = signal(false);

  protected readonly isDisabled = computed(() => this.disabled() || this.formDisabled());
  protected readonly resolvedGroups = computed(() => groupsOf(this.options(), this.groups()));
  private readonly flatOptions = computed(() => flattenOptions(this.resolvedGroups()));

  /**
   * The committed value. The `value` input is the truth whenever it changes; a pick (or a form write) the caller has
   * not echoed back stays only while its option is listed, so an "add one" picker whose chosen option leaves the
   * list shows its placeholder again, and a form control's value survives a list that is rebuilt around it.
   */
  readonly selected = linkedSignal<
    { readonly value: string | null; readonly options: readonly SelectOption[] },
    string | null
  >({
    source: () => ({ value: this.value(), options: this.flatOptions() }),
    computation: (source, previous) => {
      if (previous === undefined || previous.source.value !== source.value) {
        return source.value;
      }
      const kept = previous.value;
      return kept !== null && source.options.some((option) => option.value === kept) ? kept : source.value;
    },
  });
  protected readonly selectedOption = computed((): SelectOption | null => {
    const value = this.selected();
    return this.flatOptions().find((option) => option.value === value) ?? null;
  });
  protected readonly isChip = computed(() => this.appearance() === 'chip');
  protected readonly shownLabel = computed(() => {
    const option = this.selectedOption();
    return (this.isChip() ? option?.short : undefined) ?? option?.label ?? this.placeholder();
  });
  protected readonly isPlaceholder = computed(() => this.selectedOption() === null);
  protected readonly controlId = computed(
    () => this.inputId() ?? this.field?.controlId ?? `${this.id}-trigger`,
  );
  protected readonly describedByIds = computed(() => this.describedBy() ?? this.field?.describedBy() ?? null);
  protected readonly isInvalid = computed(() => this.invalid() || (this.field?.error() ?? '') !== '');
  protected readonly listboxLabel = computed(() => this.label() || (this.field?.label() ?? ''));

  private onChange: (value: string | null) => void = () => undefined;
  private onTouched: () => void = () => undefined;
  private popover: { ref: OverlayRef; events: Subscription } | null = null;
  private sheetRef: DialogRef<string | null> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.disposePopover();
      this.sheetRef?.close();
    });
  }

  writeValue(value: unknown): void {
    this.selected.set(typeof value === 'string' ? value : null);
  }

  registerOnChange(fn: (value: string | null) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.formDisabled.set(isDisabled);
  }

  /** For callers that put focus on the control (the board's «Run» lands on the kind). */
  focus(): void {
    this.trigger().nativeElement.focus();
  }

  protected toggle(): void {
    if (this.isOpen()) {
      this.close(null);
      return;
    }
    this.open();
  }

  protected onTriggerKeydown(event: KeyboardEvent): void {
    if (this.isOpen() || this.isDisabled() || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    // Enter and Space are the button's own click; the arrows and a letter open the list the way a native select does.
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      this.open();
    } else if (event.key.length === 1 && event.key !== ' ') {
      event.preventDefault();
      this.open(event.key);
    }
  }

  protected onBlur(): void {
    if (!this.isOpen()) {
      this.onTouched();
    }
  }

  /** Opens the listbox: a popover anchored to the button, or a sheet on the phone. */
  open(typed = ''): void {
    if (this.isOpen() || this.isDisabled()) {
      return;
    }
    const presentation = this.breakpoints.isMatched(BREAKPOINTS.phone) ? 'sheet' : 'popover';
    const data: Omit<SelectPanelData, 'close'> = {
      label: this.listboxLabel(),
      groups: this.resolvedGroups(),
      selected: this.selected(),
      presentation,
      listboxId: this.listboxId,
      typed,
    };
    this.isOpen.set(true);
    if (presentation === 'sheet') {
      this.openSheet(data);
    } else {
      this.openPopover(data);
    }
  }

  private openSheet(data: Omit<SelectPanelData, 'close'>): void {
    const ref = this.sheet.open<string | null, SelectPanelData>(SelectPanel, {
      title: this.listboxLabel(),
      data: { ...data, close: (value) => ref.close(value) },
      autoFocus: '.tc-select-panel__list',
    });
    this.sheetRef = ref;
    ref.closed.subscribe((value) => {
      this.sheetRef = null;
      this.isOpen.set(false);
      this.commit(typeof value === 'string' ? value : null);
      this.returnFocus();
    });
  }

  private openPopover(data: Omit<SelectPanelData, 'close'>): void {
    const trigger = this.trigger().nativeElement;
    const ref = this.overlay.create({
      positionStrategy: this.overlay
        .position()
        .flexibleConnectedTo(trigger)
        .withPositions([
          { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top' },
          { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom' },
          { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top' },
          { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom' },
        ])
        .withPush(true),
      scrollStrategy: this.overlay.scrollStrategies.reposition(),
      // The list is never narrower than the button it belongs to.
      minWidth: trigger.getBoundingClientRect().width,
      panelClass: 'tc-select-pane',
    });
    const injector = Injector.create({
      parent: this.injector,
      providers: [
        { provide: DIALOG_DATA, useValue: { ...data, close: (value: string | null) => this.close(value) } },
      ],
    });
    ref.attach(new ComponentPortal(SelectPanel, null, injector));
    const events = new Subscription();
    // Being subscribed makes this the overlay the CDK sends Escape to, so a dialog under it stays open; the panel
    // handles the key itself.
    events.add(ref.keydownEvents().subscribe());
    events.add(
      ref.outsidePointerEvents().subscribe((event) => {
        const target = event.target instanceof Node ? event.target : null;
        if (target === null || !trigger.contains(target)) {
          this.close(null);
        }
      }),
    );
    events.add(ref.detachments().subscribe(() => this.close(null)));
    this.popover = { ref, events };
  }

  private close(value: string | null): void {
    if (this.popover === null) {
      return;
    }
    this.disposePopover();
    this.isOpen.set(false);
    this.commit(value);
    this.returnFocus();
  }

  private disposePopover(): void {
    this.popover?.events.unsubscribe();
    this.popover?.ref.dispose();
    this.popover = null;
  }

  private commit(value: string | null): void {
    this.onTouched();
    if (value === null || value === this.selected()) {
      return;
    }
    this.selected.set(value);
    this.onChange(value);
    this.valueChange.emit(value);
  }

  private returnFocus(): void {
    // After the CDK has put focus back where the dialog opened from.
    afterNextRender(() => this.trigger().nativeElement.focus(), { injector: this.injector });
  }
}
