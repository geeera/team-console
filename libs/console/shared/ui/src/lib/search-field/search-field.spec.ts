import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { provideConsoleI18n } from '@console/shared/i18n';
import { SearchField } from './search-field';

@Component({
  imports: [SearchField, FormsModule],
  template: `
    <tc-search-field
      label="Поиск"
      placeholder="Название или номер"
      shortcut="/"
      [ngModel]="query()"
      (ngModelChange)="query.set($event)"
      (submitted)="submitted.set($event)"
      (cleared)="clears.set(clears() + 1)"
    />
  `,
})
class Host {
  readonly query = signal('');
  readonly submitted = signal<string | null>(null);
  readonly clears = signal(0);
}

function type(input: HTMLInputElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('SearchField', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideConsoleI18n()],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
  });

  async function render() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const input = root.querySelector('input') as HTMLInputElement;
    return { fixture, host: fixture.componentInstance, root, input, settle: () => fixture.whenStable() };
  }

  it('is a named search box with the key hint while empty', async () => {
    const { root, input } = await render();
    expect(input.type).toBe('search');
    expect(input.getAttribute('aria-label')).toBe('Поиск');
    expect(input.placeholder).toBe('Название или номер');
    expect(root.querySelector('kbd')?.textContent).toBe('/');
    expect(root.querySelector('[data-testid="search-clear"]')).toBeNull();
  });

  it('reports every keystroke and swaps the hint for a clear button that empties and refocuses the box', async () => {
    const { host, root, input, settle } = await render();
    type(input, 'ban');
    await settle();
    expect(host.query()).toBe('ban');
    expect(root.querySelector('kbd')).toBeNull();
    const clear = root.querySelector<HTMLButtonElement>('[data-testid="search-clear"]');
    expect(clear?.getAttribute('aria-label')).toBe('Очистить поиск');

    clear?.click();
    await settle();
    expect(host.query()).toBe('');
    expect(input.value).toBe('');
    expect(host.clears()).toBe(1);
    expect(document.activeElement === input || !document.body.contains(input)).toBe(true);
  });

  it('clears on Escape without letting the key out, and submits on Enter', async () => {
    const { host, input, settle } = await render();
    type(input, 'x');
    await settle();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(escape);
    await settle();
    expect(escape.defaultPrevented).toBe(true);
    expect(host.query()).toBe('');

    type(input, 'done');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(host.submitted()).toBe('done');
  });

  it('shows a value written from the form', async () => {
    const { host, input, settle } = await render();
    host.query.set('from outside');
    await settle();
    expect(input.value).toBe('from outside');
  });
});
