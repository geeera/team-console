import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  forwardRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NG_VALUE_ACCESSOR, type ControlValueAccessor } from '@angular/forms';
import { TranslocoService } from '@console/shared/i18n';
import { IconButton } from '../button/button';
import { Field } from '../field/field';
import { Icon } from '../icon/icon';

export type SearchFieldSize = 'md' | 'sm';

/**
 * The kit's search box (#1423 S3): a `type="search"` input in the kit's input box with the search glyph in front, a
 * clear button once there is text, and an optional keyboard hint («/», «⌘K») while there is none — hidden on a
 * coarse pointer, where there is no keyboard to press it on. The value is the text through `ControlValueAccessor`,
 * reported on every keystroke; Escape clears a non-empty box (and stops there, so a dialog around it stays open),
 * Enter is `submitted`. Inside `tc-field` it takes the field's id and description; elsewhere `label` names it.
 *
 * ```html
 * <tc-search-field [label]="t('decisions.search')" [placeholder]="t('decisions.searchHint')" shortcut="/" size="sm"
 *   [(ngModel)]="query" />
 * ```
 */
@Component({
  selector: 'tc-search-field',
  imports: [Icon, IconButton],
  template: `
    <div class="tc-search-field__group tc-field-edge">
      <tc-icon class="tc-search-field__icon" name="search" size="sm" />
      <input
        #textInput
        class="tc-search-field__input"
        type="search"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="search"
        [id]="controlId()"
        [attr.aria-label]="ownLabel()"
        [attr.aria-describedby]="describedByIds()"
        [placeholder]="placeholder()"
        [value]="text()"
        [disabled]="isDisabled()"
        (input)="onInput($event)"
        (blur)="onTouched()"
        (keydown)="onKeydown($event)"
      />
      @if (text() !== '') {
        <button
          tc-icon-button
          type="button"
          class="tc-search-field__clear"
          data-testid="search-clear"
          [attr.aria-label]="clearLabel()"
          [disabled]="isDisabled()"
          (click)="clear()"
        >
          <tc-icon name="x" size="sm" />
        </button>
      } @else if (shortcut() !== '') {
        <kbd class="tc-kbd tc-search-field__kbd" aria-hidden="true">{{ shortcut() }}</kbd>
      }
    </div>
  `,
  styleUrl: './search-field.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => SearchField), multi: true }],
  host: {
    class: 'tc-search-field',
    '[class.tc-search-field--sm]': 'size() === "sm"',
    '[class.tc-search-field--disabled]': 'isDisabled()',
  },
})
export class SearchField implements ControlValueAccessor {
  /** The accessible name outside `tc-field`; filter boxes rarely have a visible label. */
  readonly label = input('');
  readonly placeholder = input('');
  /** The key that focuses the box, shown as a key cap while the box is empty; the caller binds the key itself. */
  readonly shortcut = input('');
  readonly size = input<SearchFieldSize>('md');
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Outside `tc-field`: the input's id and its description. */
  readonly inputId = input<string | null>(null);
  readonly describedBy = input<string | null>(null);

  /** Enter in the box, with the text at that moment. */
  readonly submitted = output<string>();
  /** The clear button or Escape emptied the box. */
  readonly cleared = output<void>();

  protected readonly field = inject(Field, { optional: true });
  private readonly transloco = inject(TranslocoService);
  private readonly textInput = viewChild.required<ElementRef<HTMLInputElement>>('textInput');

  protected readonly text = signal('');
  private readonly formDisabled = signal(false);

  protected readonly isDisabled = computed(() => this.disabled() || this.formDisabled());
  protected readonly controlId = computed(() => this.inputId() ?? this.field?.controlId ?? null);
  protected readonly ownLabel = computed(() =>
    this.field === null && this.label() !== '' ? this.label() : null,
  );
  protected readonly describedByIds = computed(() => this.describedBy() ?? this.field?.describedBy() ?? null);
  protected readonly clearLabel = computed(() => this.transloco.translate('ui.searchField.clear'));

  private onChange: (value: string) => void = () => undefined;
  protected onTouched: () => void = () => undefined;

  writeValue(value: unknown): void {
    this.text.set(typeof value === 'string' ? value : '');
  }

  registerOnChange(fn: (value: string) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.formDisabled.set(isDisabled);
  }

  /** For the caller's shortcut key and for a story's play. */
  focus(): void {
    this.textInput().nativeElement.focus();
  }

  /** Empties the box and keeps focus in it, so the next search can be typed at once. */
  clear(): void {
    if (this.text() !== '') {
      this.text.set('');
      this.onChange('');
    }
    this.textInput().nativeElement.focus();
    this.cleared.emit();
  }

  protected onInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.text.set(value);
    this.onChange(value);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.text() !== '') {
      event.preventDefault();
      event.stopPropagation();
      this.clear();
      return;
    }
    if (event.key === 'Enter') {
      this.submitted.emit(this.text());
    }
  }
}
