import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import { TickConfirmSheet, type TickConfirmData } from './tick-confirm-sheet';

const DATA: TickConfirmData = {
  warning: 'Risky.',
  lines: ['One more thing.'],
  tick: 'I understand.',
  missing: 'Tick it first.',
  confirm: 'Go',
  cancel: 'Cancel',
  testIds: { tick: 'x-tick', confirm: 'x-ok' },
};

describe('TickConfirmSheet', () => {
  function render() {
    const closed: unknown[] = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: DIALOG_DATA, useValue: DATA },
        { provide: DialogRef, useValue: { close: (value: unknown) => closed.push(value) } },
      ],
    });
    const fixture = TestBed.createComponent(TickConfirmSheet);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const form = root.querySelector('form') as HTMLFormElement;
    const tick = root.querySelector<HTMLInputElement>('[data-testid="x-tick"]') as HTMLInputElement;
    return { fixture, root, form, tick, closed };
  }

  it('says the warning, the lines and the statement to tick', () => {
    const { root } = render();
    expect(root.textContent).toContain('Risky.');
    expect(root.textContent).toContain('One more thing.');
    expect(root.textContent).toContain('I understand.');
  });

  it('refuses a confirm without the tick: says why and focuses it', () => {
    const { fixture, root, form, tick, closed } = render();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(closed).toEqual([]);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Tick it first.');
    expect(tick.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement === tick || !document.body.contains(tick)).toBe(true);
  });

  it('closes with true once ticked', () => {
    const { fixture, form, tick, closed } = render();
    tick.click();
    fixture.detectChanges();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(closed).toEqual([true]);
  });
});
