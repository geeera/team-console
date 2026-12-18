import { BreakpointObserver } from '@angular/cdk/layout';
import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Field } from '../field/field';
import { Select, type SelectGroup, type SelectOption } from './select';

const OPTIONS: readonly SelectOption[] = [
  { value: 'audit', label: 'Аудит' },
  { value: 'burn', label: 'Добор задач' },
  { value: 'chat', label: 'Чат с PM', disabled: true },
  { value: 'digest', label: 'Сводка', hint: 'раз в день' },
  { value: 'design', label: 'Дизайн' },
];

const GROUPS: readonly SelectGroup[] = [
  { label: 'В сети', options: OPTIONS.slice(0, 2) },
  { label: 'Не в сети', options: OPTIONS.slice(2) },
];

@Component({
  imports: [Select, Field],
  template: `
    <tc-field label="Тип запуска" hint="Что запустить" [error]="error()" required>
      <tc-select
        data-testid="kind"
        [options]="options()"
        [groups]="groups()"
        [value]="value()"
        [placeholder]="placeholder()"
        [disabled]="disabled()"
        (valueChange)="picked.set($event)"
      />
    </tc-field>
    <button id="after" type="button">After</button>
  `,
})
class Host {
  readonly options = signal(OPTIONS);
  readonly groups = signal<readonly SelectGroup[] | null>(null);
  readonly value = signal<string | null>('burn');
  readonly placeholder = signal('Выберите…');
  readonly disabled = signal(false);
  readonly error = signal('');
  readonly picked = signal<string | null>(null);
}

@Component({
  imports: [Select, ReactiveFormsModule],
  template: `<label for="kind">Тип</label
    ><tc-select inputId="kind" label="Тип" [options]="options" [formControl]="control" />`,
})
class FormHost {
  readonly options = OPTIONS;
  readonly control = new FormControl<string | null>('digest');
}

@Component({
  imports: [Select],
  template: `<tc-select
    appearance="chip"
    data-testid="chip"
    label="Проект"
    [options]="options"
    [value]="value()"
    [on]="value() !== ''"
    (valueChange)="value.set($event)"
  />`,
})
class ChipHost {
  readonly options: readonly SelectOption[] = [
    { value: '', label: 'Все проекты', short: 'Все' },
    { value: 'tc', label: 'team-console' },
  ];
  readonly value = signal('');
}

@Component({
  imports: [Select, ReactiveFormsModule],
  template: `
    <div role="dialog" aria-modal="true" aria-label="Задача" data-testid="modal">
      <tc-select
        data-testid="clear"
        label="Раннер"
        placeholder="Выберите раннер"
        clearable
        required
        [options]="options"
        [value]="value()"
        (valueChange)="value.set($event)"
      />
      <tc-select data-testid="form" label="Тип" clearable [options]="options" [formControl]="control" />
    </div>
  `,
})
class ClearHost {
  readonly options: readonly SelectOption[] = [
    { value: 'mac', label: 'Mac mini' },
    { value: 'linux', label: 'Linux box' },
  ];
  readonly value = signal<string>('mac');
  readonly control = new FormControl<string | null>('linux');
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  TestBed.tick();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function overlay(): HTMLElement | null {
  return document.querySelector('.cdk-overlay-container');
}

function listbox(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="listbox"]');
}

function options(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

function activeOption(): HTMLElement | null {
  const id = listbox()?.getAttribute('aria-activedescendant') ?? null;
  return id === null ? null : document.getElementById(id);
}

/** A key press, rendered: the panel lives in the overlay, which only the application tick redraws (zoneless). */
function key(target: Element | null, name: string, init: KeyboardEventInit = {}): void {
  target?.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }),
  );
  TestBed.tick();
}

describe('Select', () => {
  let isPhone = false;

  beforeEach(async () => {
    isPhone = false;
    await TestBed.configureTestingModule({
      imports: [Host, FormHost, ChipHost, ClearHost],
      providers: [
        provideConsoleI18n(),
        { provide: BreakpointObserver, useValue: { isMatched: () => isPhone } },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
  });

  afterEach(() => {
    overlay()?.remove();
  });

  async function render() {
    const fixture = TestBed.createComponent(Host);
    fixture.autoDetectChanges();
    await settle();
    const root = fixture.nativeElement as HTMLElement;
    const trigger = root.querySelector('[data-testid="kind"]') as HTMLButtonElement;
    const open = async (): Promise<void> => {
      trigger.click();
      await settle();
    };
    return { fixture, host: fixture.componentInstance, root, trigger, open };
  }

  it('is a combobox button named by the field, showing the chosen option, with the test id on the button alone', async () => {
    const { root, trigger } = await render();
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.getAttribute('role')).toBe('combobox');
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.textContent?.trim()).toBe('Добор задач');
    expect(trigger.getAttribute('data-value')).toBe('burn');
    expect(root.querySelector(`label[for="${trigger.id}"]`)?.textContent?.trim()).toBe('Тип запуска');
    expect(trigger.getAttribute('aria-required')).toBe('true');
    expect(document.getElementById(trigger.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Что запустить',
    );
    expect(root.querySelectorAll('[data-testid="kind"]')).toHaveLength(1);
    expect(root.querySelector('tc-select')?.hasAttribute('data-testid')).toBe(false);
  });

  it('hands focus from its host to the button, and keeps the host out of the Tab order (#1423 S7)', async () => {
    const { root, trigger } = await render();
    const host = root.querySelector('tc-select') as HTMLElement;
    expect(host.tabIndex).toBe(-1);
    host.focus();
    expect(document.activeElement).toBe(trigger);
  });

  it('shows the placeholder while nothing (or nothing it knows) is chosen', async () => {
    const { host, trigger } = await render();
    host.value.set(null);
    await settle();
    expect(trigger.textContent?.trim()).toBe('Выберите…');
    expect(trigger.classList.contains('tc-select__trigger--placeholder')).toBe(true);
    expect(trigger.hasAttribute('data-value')).toBe(false);
    host.value.set('gone');
    await settle();
    expect(trigger.textContent?.trim()).toBe('Выберите…');
  });

  it('marks an option written in another language with its lang, on the button and in the list (#1423 S7)', async () => {
    const { host, trigger, open } = await render();
    host.options.set([
      { value: 'ru', label: 'Русский', lang: 'ru' },
      { value: 'en', label: 'English', lang: 'en' },
      { value: 'plain', label: 'Без языка' },
    ]);
    host.value.set('en');
    await settle();
    expect(trigger.querySelector('.tc-select__value')?.getAttribute('lang')).toBe('en');
    await open();
    const labels = options().map((option) => option.querySelector('.tc-select-panel__label'));
    expect(labels.map((label) => label?.getAttribute('lang') ?? null)).toEqual(['ru', 'en', null]);
    key(listbox(), 'Escape');
    host.value.set('plain');
    await settle();
    expect(trigger.querySelector('.tc-select__value')?.hasAttribute('lang')).toBe(false);
  });

  it('marks the field error on the button', async () => {
    const { host, trigger } = await render();
    expect(trigger.getAttribute('aria-invalid')).toBeNull();
    host.error.set('Выберите тип');
    await settle();
    expect(trigger.getAttribute('aria-invalid')).toBe('true');
  });

  it('opens a listbox named by the field with the chosen option active, and picks with Enter', async () => {
    const { host, trigger, open } = await render();
    await open();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const list = listbox();
    expect(list?.getAttribute('aria-label')).toBe('Тип запуска');
    expect(trigger.getAttribute('aria-controls')).toBe(list?.id);
    expect(document.activeElement).toBe(list);
    expect(options().map((option) => option.getAttribute('aria-selected'))).toEqual([
      'false',
      'true',
      'false',
      'false',
      'false',
    ]);
    expect(options()[2]?.getAttribute('aria-disabled')).toBe('true');
    expect(activeOption()?.getAttribute('data-value')).toBe('burn');

    key(list, 'ArrowDown');
    expect(activeOption()?.getAttribute('data-value')).toBe('digest');
    key(list, 'Enter');
    await settle();
    expect(host.picked()).toBe('digest');
    expect(listbox()).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.textContent?.trim()).toBe('Сводка');
    expect(document.activeElement).toBe(trigger);
  });

  it('moves with ↑ ↓ Home End without wrapping, skipping a disabled option, and picks with Space', async () => {
    const { host, open } = await render();
    await open();
    const list = listbox();
    key(list, 'ArrowUp');
    expect(activeOption()?.getAttribute('data-value')).toBe('audit');
    key(list, 'ArrowUp');
    expect(activeOption()?.getAttribute('data-value')).toBe('audit');
    key(list, 'End');
    expect(activeOption()?.getAttribute('data-value')).toBe('design');
    key(list, 'ArrowDown');
    expect(activeOption()?.getAttribute('data-value')).toBe('design');
    key(list, 'Home');
    expect(activeOption()?.getAttribute('data-value')).toBe('audit');
    key(list, 'ArrowDown');
    key(list, 'ArrowDown');
    expect(activeOption()?.getAttribute('data-value')).toBe('digest');
    key(list, ' ');
    await settle();
    expect(host.picked()).toBe('digest');
  });

  it('types ahead: a letter lands on the first match, the same letter again on the next', async () => {
    const { open } = await render();
    await open();
    const list = listbox();
    key(list, 'д');
    expect(activeOption()?.getAttribute('data-value')).toBe('burn');
    key(list, 'д');
    expect(activeOption()?.getAttribute('data-value')).toBe('design');
    key(list, 'д');
    expect(activeOption()?.getAttribute('data-value')).toBe('burn');
  });

  it('closes on Escape and a click outside without a change, and gives focus back to the button', async () => {
    const { host, trigger, open } = await render();
    await open();
    key(listbox(), 'ArrowDown');
    key(listbox(), 'Escape');
    await settle();
    expect(listbox()).toBeNull();
    expect(host.picked()).toBeNull();
    expect(trigger.textContent?.trim()).toBe('Добор задач');
    expect(document.activeElement).toBe(trigger);

    await open();
    document.getElementById('after')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settle();
    expect(listbox()).toBeNull();
    expect(host.picked()).toBeNull();
  });

  it('Tab picks the active option and hands the focus to the button inside the keydown, so the Tab moves on (#1439)', async () => {
    const { host, trigger, open } = await render();
    await open();
    key(listbox(), 'ArrowDown');
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    let focusedInKeydown: Element | null = null;
    listbox()?.addEventListener('keydown', () => (focusedInKeydown = document.activeElement));
    listbox()?.dispatchEvent(tab);
    // The browser's own Tab runs after the keydown, from where the focus is then: the button.
    expect(tab.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(focusedInKeydown).toBe(trigger);
    await settle();
    expect(listbox()).toBeNull();
    expect(host.picked()).toBe('digest');
    expect(trigger.textContent?.trim()).toBe('Сводка');

    // Tab on the chosen option leaves the value as it was.
    host.picked.set(null);
    await open();
    key(listbox(), 'Tab');
    await settle();
    expect(listbox()).toBeNull();
    expect(host.picked()).toBeNull();
  });

  it('keeps keys pressed before the list holds the focus: ↓ then an immediate Enter picks the next option (#1439)', async () => {
    const { host, trigger } = await render();
    trigger.focus();
    const press = (name: string): void => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    };
    press('ArrowDown');
    // The same frame, no render yet: the list has not taken the focus, so the keys still land on the button.
    expect(document.activeElement).toBe(trigger);
    press('ArrowDown');
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    trigger.dispatchEvent(enter);
    // Never the button's own click, which would close the list with no change.
    expect(enter.defaultPrevented).toBe(true);
    await settle();
    expect(listbox()).toBeNull();
    expect(host.picked()).toBe('digest');
  });

  it('picks an option by click, never a disabled one', async () => {
    const { host, open } = await render();
    await open();
    options()[2]?.click();
    await settle();
    expect(listbox()).not.toBeNull();
    expect(host.picked()).toBeNull();
    options()[4]?.click();
    await settle();
    expect(listbox()).toBeNull();
    expect(host.picked()).toBe('design');
  });

  it('opens from the closed button on an arrow key, and on a typed letter lands on its match', async () => {
    const { trigger } = await render();
    key(trigger, 'ArrowDown');
    await settle();
    expect(listbox()).not.toBeNull();
    expect(activeOption()?.getAttribute('data-value')).toBe('burn');
    key(listbox(), 'Escape');
    await settle();

    key(trigger, 'с');
    await settle();
    expect(listbox()).not.toBeNull();
    expect(activeOption()?.getAttribute('data-value')).toBe('digest');
  });

  it('reports a pick once, like a native change: the same option again emits nothing', async () => {
    const { host, open } = await render();
    await open();
    key(listbox(), 'Enter');
    await settle();
    expect(host.picked()).toBeNull();
  });

  it('keeps a pick the caller has not echoed only while its option is listed (an "add one" picker)', async () => {
    const { host, trigger, open } = await render();
    host.value.set(null);
    await settle();
    await open();
    options()[4]?.click();
    await settle();
    expect(host.picked()).toBe('design');
    expect(trigger.textContent?.trim()).toBe('Дизайн');

    // The caller consumed the pick and took the option out of the list: nothing is chosen any more.
    host.options.set(OPTIONS.slice(0, 4));
    await settle();
    expect(trigger.textContent?.trim()).toBe('Выберите…');

    // It comes back: still nothing chosen, so picking it again is a change the caller hears.
    host.options.set(OPTIONS);
    host.picked.set(null);
    await settle();
    expect(trigger.textContent?.trim()).toBe('Выберите…');
    await open();
    options()[4]?.click();
    await settle();
    expect(host.picked()).toBe('design');
  });

  it('is disabled as a whole: the button is disabled and a click opens nothing', async () => {
    const { host, trigger, open } = await render();
    host.disabled.set(true);
    await settle();
    expect(trigger.disabled).toBe(true);
    await open();
    expect(listbox()).toBeNull();
  });

  it('renders groups as labelled role=group runs split by a separator, with one flat key order', async () => {
    const { host, open } = await render();
    host.groups.set(GROUPS);
    await settle();
    await open();
    const groups = Array.from(document.querySelectorAll('[role="group"]'));
    expect(
      groups.map(
        (group) => document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent,
      ),
    ).toEqual(['В сети', 'Не в сети']);
    expect(document.querySelectorAll('[role="separator"]')).toHaveLength(1);
    key(listbox(), 'End');
    expect(activeOption()?.getAttribute('data-value')).toBe('design');
    key(listbox(), 'ArrowUp');
    expect(activeOption()?.getAttribute('data-value')).toBe('digest');
    key(listbox(), 'ArrowUp');
    expect(activeOption()?.getAttribute('data-value')).toBe('burn');
  });

  describe('with Angular forms', () => {
    it('shows the control value, writes a pick back, and follows disable()', async () => {
      const fixture = TestBed.createComponent(FormHost);
      fixture.autoDetectChanges();
      await settle();
      const host = fixture.componentInstance;
      const trigger = fixture.nativeElement.querySelector('#kind') as HTMLButtonElement;
      expect(trigger.textContent?.trim()).toBe('Сводка');
      expect(fixture.nativeElement.querySelector('label[for="kind"]')).not.toBeNull();

      trigger.click();
      await settle();
      expect(listbox()?.getAttribute('aria-label')).toBe('Тип');
      key(listbox(), 'ArrowUp');
      key(listbox(), 'Enter');
      await settle();
      expect(host.control.value).toBe('burn');
      expect(host.control.touched).toBe(true);
      expect(trigger.textContent?.trim()).toBe('Добор задач');

      host.control.setValue('audit');
      await settle();
      expect(trigger.textContent?.trim()).toBe('Аудит');

      host.control.disable();
      await settle();
      expect(trigger.disabled).toBe(true);
    });
  });

  describe('on the phone', () => {
    it('opens the list in a sheet titled by the field, and a pick closes it', async () => {
      isPhone = true;
      const { host, trigger, open } = await render();
      await open();
      const sheet = overlay()?.querySelector('tc-sheet-container') as HTMLElement;
      expect(sheet.getAttribute('role')).toBe('dialog');
      expect(sheet.querySelector('.tc-sheet__title')?.textContent?.trim()).toBe('Тип запуска');
      expect(sheet.querySelector('[role="listbox"]')).not.toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      options()[0]?.click();
      await settle();
      await settle();
      expect(host.picked()).toBe('audit');
      expect(overlay()?.querySelector('tc-sheet-container')).toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });
  });

  describe('as a filter chip (#1423 S9a)', () => {
    it('names itself by its label, shows an option short where it has one, and looks on while the filter applies', async () => {
      const fixture = TestBed.createComponent(ChipHost);
      fixture.autoDetectChanges();
      await settle();
      const root = fixture.nativeElement as HTMLElement;
      const select = root.querySelector('tc-select') as HTMLElement;
      const trigger = root.querySelector('[data-testid="chip"]') as HTMLButtonElement;
      expect(select.classList).toContain('tc-select--chip');
      expect(select.classList).not.toContain('tc-select--on');
      // Named once by the label; the label on the pill is hidden from assistive tech, so the value reads «Все» (#1423 S9b).
      expect(trigger.getAttribute('aria-label')).toBe('Проект');
      expect(trigger.getAttribute('aria-labelledby')).toBeNull();
      expect(trigger.querySelector('.tc-select__chip-label')?.getAttribute('aria-hidden')).toBe('true');
      expect(trigger.textContent?.replace(/\s+/g, ' ').trim()).toBe('Проект: Все');
      expect(trigger.classList).toContain('tc-chip-pill');
      expect(trigger.classList).not.toContain('tc-chip-pill--on');

      trigger.click();
      await settle();
      // The list keeps the whole labels; only the chip is short.
      expect(options().map((option) => option.textContent?.trim())).toEqual(['Все проекты', 'team-console']);
      options()[1]?.click();
      await settle();
      expect(fixture.componentInstance.value()).toBe('tc');
      expect(trigger.textContent?.replace(/\s+/g, ' ').trim()).toBe('Проект: team-console');
      expect(select.classList).toContain('tc-select--on');
      expect(trigger.classList).toContain('tc-chip-pill--on');
    });
  });

  describe('clearable, required and inside a modal host (#1439)', () => {
    async function renderClear() {
      const fixture = TestBed.createComponent(ClearHost);
      fixture.autoDetectChanges();
      await settle();
      const root = fixture.nativeElement as HTMLElement;
      return {
        host: fixture.componentInstance,
        modal: root.querySelector('[data-testid="modal"]') as HTMLElement,
        clear: root.querySelector('[data-testid="clear"]') as HTMLButtonElement,
        form: root.querySelector('[data-testid="form"]') as HTMLButtonElement,
      };
    }

    it('lists the placeholder first and picking it clears the value: `` out, the placeholder back', async () => {
      const { host, clear } = await renderClear();
      expect(clear.getAttribute('aria-required')).toBe('true');
      clear.click();
      await settle();
      expect(options().map((option) => option.textContent?.trim())).toEqual([
        'Выберите раннер',
        'Mac mini',
        'Linux box',
      ]);
      expect(options()[0]?.classList).toContain('tc-select-panel__option--clear');
      options()[0]?.click();
      await settle();
      expect(host.value()).toBe('');
      expect(clear.textContent?.trim()).toBe('Выберите раннер');
      expect(clear.classList).toContain('tc-select__trigger--placeholder');

      // With nothing chosen the placeholder is the selected row.
      clear.click();
      await settle();
      expect(options()[0]?.getAttribute('aria-selected')).toBe('true');
      options()[1]?.click();
      await settle();
      expect(host.value()).toBe('mac');
    });

    it('clears a form control to null', async () => {
      const { host, form } = await renderClear();
      form.click();
      await settle();
      options()[0]?.click();
      await settle();
      expect(host.control.value).toBeNull();
      expect(form.textContent?.trim()).toBe('');
    });

    it('is owned by the aria-modal host it sits in while open, so the overlay reads as part of the dialog', async () => {
      const { modal, clear } = await renderClear();
      expect(modal.getAttribute('aria-owns')).toBeNull();
      clear.click();
      await settle();
      const pane = listbox()?.closest('.cdk-overlay-pane');
      expect(pane?.id).toBeTruthy();
      expect(modal.getAttribute('aria-owns')?.split(' ')).toContain(pane?.id);
      key(listbox(), 'Escape');
      await settle();
      expect(modal.getAttribute('aria-owns') ?? '').toBe('');
    });
  });
});
