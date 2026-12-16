import { TestBed } from '@angular/core/testing';

/** One option of an open kit `Select`, as a spec reads it. */
export interface SelectOptionView {
  readonly value: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly selected: boolean;
}

/** The listbox renders in the overlay on the application tick (zoneless), so a step waits for one. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  TestBed.tick();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function optionsOf(listbox: HTMLElement): SelectOptionView[] {
  return Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]')).map((option) => ({
    value: option.dataset['value'] ?? '',
    label: option.querySelector('.tc-select-panel__label')?.textContent?.trim() ?? '',
    disabled: option.getAttribute('aria-disabled') === 'true',
    selected: option.getAttribute('aria-selected') === 'true',
  }));
}

/** Presses the kit `Select`'s button (the element carrying the consumer's `data-testid` or id) and answers its listbox. */
export async function openSelect(trigger: HTMLElement): Promise<HTMLElement> {
  trigger.click();
  await settled();
  const listbox = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
  if (listbox === null) {
    throw new Error(`The select "${trigger.id}" did not open; is it disabled?`);
  }
  return listbox;
}

/** Opens the select, reads its options and closes it again without a change. */
export async function selectOptionsOf(trigger: HTMLElement): Promise<SelectOptionView[]> {
  const listbox = await openSelect(trigger);
  const options = optionsOf(listbox);
  listbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settled();
  return options;
}

/** Opens the select and picks the option with `value`, as a click does. */
export async function pickSelectOption(trigger: HTMLElement, value: string): Promise<void> {
  const listbox = await openSelect(trigger);
  const option = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (candidate) => candidate.dataset['value'] === value,
  );
  if (option === undefined) {
    throw new Error(`The select "${trigger.id}" has no option "${value}"`);
  }
  option.click();
  await settled();
}

/** The chosen value (`null` while the placeholder shows) and the words on the button. */
export function selectValueOf(trigger: HTMLElement): string | null {
  return trigger.getAttribute('data-value');
}

export function selectLabelOf(trigger: HTMLElement): string {
  return trigger.querySelector('.tc-select__value')?.textContent?.trim() ?? '';
}
