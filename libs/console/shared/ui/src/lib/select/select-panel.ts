import { DIALOG_DATA } from '@angular/cdk/dialog';
import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { Icon } from '../icon/icon';
import {
  flattenOptions,
  stepIndex,
  TYPE_AHEAD_RESET_MS,
  typeAheadIndexOf,
  type SelectGroup,
  type SelectOption,
  type SelectStep,
} from './select-options';

/**
 * How the list was left: `return` puts focus back on the button after the next render; `tab` puts it there at once,
 * inside the Tab's keydown, so the browser's own Tab carries on from the button.
 */
export type SelectClose = 'return' | 'tab';

/** What `Select` hands its listbox; `close` ends it — with the picked value, or `null` to change nothing. */
export interface SelectPanelData {
  /** The listbox's accessible name: the field's label. */
  readonly label: string;
  readonly groups: readonly SelectGroup[];
  readonly selected: string | null;
  readonly presentation: 'popover' | 'sheet';
  /** The trigger's `aria-controls` target. */
  readonly listboxId: string;
  /** A letter typed on the closed trigger: the list opens on the first option it matches. */
  readonly typed: string;
  readonly close: (value: string | null, how?: SelectClose) => void;
}

const STEP_KEYS: Readonly<Record<string, SelectStep>> = {
  ArrowDown: 1,
  ArrowUp: -1,
  Home: 'first',
  End: 'last',
};

/**
 * The listbox behind `Select` (#1423): `role="listbox"` holding the focus, `aria-activedescendant` on the active
 * option (APG select-only combobox). ↑ ↓ Home End move without wrapping and skip disabled options, letters type
 * ahead, Enter or Space picks, Escape closes without a change. A popover on the Mac, the body of a `Sheet` on the
 * phone (the sheet is the frame there).
 */
@Component({
  selector: 'tc-select-panel',
  imports: [Icon, NgTemplateOutlet],
  templateUrl: './select-panel.html',
  styleUrl: './select-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-select-panel',
    '[class.tc-select-panel--sheet]': 'isSheet',
  },
})
export class SelectPanel {
  protected readonly data = inject<SelectPanelData>(DIALOG_DATA);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly document = inject(DOCUMENT);

  protected readonly isSheet = this.data.presentation === 'sheet';
  protected readonly groups = this.data.groups;
  protected readonly options = flattenOptions(this.data.groups);
  protected readonly active = signal(-1);
  protected readonly activeId = computed(() => {
    const index = this.active();
    return index < 0 ? null : this.optionId(index);
  });

  private typeAhead = '';
  private typeAheadTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.active.set(this.startIndex());
    const injector = inject(Injector);
    afterNextRender(
      () => {
        if (!this.isSheet) {
          this.listbox().focus();
        }
        this.scrollActiveIntoView();
      },
      { injector },
    );
    inject(DestroyRef).onDestroy(() => this.clearTypeAheadTimer());
  }

  /** Each option's id is its index in the flat list, so a group boundary changes nothing for the keys. */
  protected optionId(index: number): string {
    return `${this.data.listboxId}-o${String(index)}`;
  }

  protected flatIndex(group: number, item: number): number {
    let index = item;
    for (let g = 0; g < group; g += 1) {
      index += this.groups[g]?.options.length ?? 0;
    }
    return index;
  }

  protected groupLabelId(group: number): string {
    return `${this.data.listboxId}-g${String(group)}`;
  }

  protected isSelected(option: SelectOption): boolean {
    return option.value === this.data.selected;
  }

  /** The pointer acts through the list, which holds the focus; the options themselves are not interactive. */
  protected onClick(event: MouseEvent): void {
    const option = this.optionAt(event.target);
    if (option !== null && option.disabled !== true) {
      this.data.close(option.value);
    }
  }

  protected onPointerMove(event: PointerEvent): void {
    const index = this.indexAt(event.target);
    if (index >= 0 && this.options[index]?.disabled !== true) {
      this.active.set(index);
    }
  }

  private indexAt(target: EventTarget | null): number {
    const row = target instanceof Element ? target.closest<HTMLElement>('[role="option"]') : null;
    const index = Number(row?.dataset['index'] ?? NaN);
    return Number.isInteger(index) ? index : -1;
  }

  private optionAt(target: EventTarget | null): SelectOption | null {
    return this.options[this.indexAt(target)] ?? null;
  }

  /** A key pressed on the button while the list opens, before the list holds the focus (#1439). */
  handleKey(event: KeyboardEvent): void {
    this.onKeydown(event);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const step = STEP_KEYS[event.key];
    if (step !== undefined) {
      event.preventDefault();
      this.activate(stepIndex(this.options, this.active(), step));
      return;
    }
    switch (event.key) {
      case 'Enter':
        event.preventDefault();
        this.pickActive();
        return;
      case ' ':
        event.preventDefault();
        // Space inside a typed word is part of it ("Team Console"); on its own it picks.
        if (this.typeAhead === '') {
          this.pickActive();
        } else {
          this.type(' ');
        }
        return;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        this.data.close(null);
        return;
      case 'Tab': {
        // APG: Tab picks the active option and moves on (#1439). The popover is not in the page's Tab order, so the
        // focus goes back to the button within this keydown and the browser's Tab continues from there. The sheet's
        // focus trap handles its own Tab.
        if (!this.isSheet) {
          const option = this.options[this.active()];
          this.data.close(option !== undefined && option.disabled !== true ? option.value : null, 'tab');
        }
        return;
      }
      default:
        if (event.key.length === 1) {
          event.preventDefault();
          this.type(event.key);
        }
    }
  }

  private pickActive(): void {
    const option = this.options[this.active()];
    if (option !== undefined && option.disabled !== true) {
      this.data.close(option.value);
    }
  }

  private type(char: string): void {
    this.clearTypeAheadTimer();
    this.typeAhead += char;
    this.typeAheadTimer = setTimeout(() => {
      this.typeAhead = '';
      this.typeAheadTimer = null;
    }, TYPE_AHEAD_RESET_MS);
    const index = typeAheadIndexOf(this.options, this.active(), this.typeAhead);
    if (index >= 0) {
      this.activate(index);
    }
  }

  private activate(index: number): void {
    if (index < 0 || index === this.active()) {
      return;
    }
    this.active.set(index);
    this.scrollActiveIntoView();
  }

  private clearTypeAheadTimer(): void {
    if (this.typeAheadTimer !== null) {
      clearTimeout(this.typeAheadTimer);
      this.typeAheadTimer = null;
    }
  }

  /** The option the typed letter matches, else the selected one, else the first enabled one. */
  private startIndex(): number {
    const typed = typeAheadIndexOf(this.options, -1, this.data.typed);
    if (typed >= 0) {
      // The letter keeps counting: the next one typed in the list continues the same word.
      this.type(this.data.typed);
      return typed;
    }
    const selected = this.options.findIndex((option) => option.value === this.data.selected);
    return selected >= 0 ? selected : stepIndex(this.options, -1, 'first');
  }

  private listbox(): HTMLElement {
    return (
      this.host.nativeElement.querySelector<HTMLElement>('.tc-select-panel__list') ?? this.host.nativeElement
    );
  }

  private scrollActiveIntoView(): void {
    const id = this.activeId();
    const element = id === null ? null : this.document.getElementById(id);
    // jsdom has no scrollIntoView; a list that fits needs none.
    if (element !== null && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }
}
