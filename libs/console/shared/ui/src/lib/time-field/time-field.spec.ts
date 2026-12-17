import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Field } from '../field/field';
import { TimeField, type TimeFieldProblem } from './time-field';

@Component({
  imports: [TimeField, Field, ReactiveFormsModule],
  template: `
    <tc-field label="Время" [error]="problem()?.message ?? ''" required>
      <tc-time-field
        data-testid="time"
        [formControl]="control"
        [min]="min()"
        [max]="max()"
        (problemChange)="problem.set($event)"
      />
    </tc-field>
  `,
})
class Host {
  readonly control = new FormControl<string | null>('09:30');
  readonly min = signal<string | null>(null);
  readonly max = signal<string | null>(null);
  readonly problem = signal<TimeFieldProblem | null>(null);
}

function type(input: HTMLInputElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function key(target: Element, name: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
}

describe('TimeField', () => {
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

  it('is a numeric text field named by its tc-field, never a native time input', async () => {
    const { root, input } = await render();
    expect(input.type).toBe('text');
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(input.placeholder).toBe('ЧЧ:ММ');
    expect(input.value).toBe('09:30');
    expect(root.querySelector('label')?.getAttribute('for')).toBe(input.id);
    expect(input.getAttribute('aria-required')).toBe('true');
  });

  it('moves its test id to the text input (#1423 S7)', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('tc-time-field')?.hasAttribute('data-testid')).toBe(false);
    expect(root.querySelector('[data-testid="time"]')?.tagName).toBe('INPUT');
  });

  it('reads what was typed on blur, in the lenient shapes, and leaves the value alone per keystroke', async () => {
    const { host, input, settle } = await render();
    type(input, '7');
    await settle();
    expect(host.control.value).toBe('09:30');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.control.value).toBe('07:00');
    expect(input.value).toBe('07:00');

    type(input, '1815');
    key(input, 'Enter');
    await settle();
    expect(host.control.value).toBe('18:15');
  });

  it('keeps text that is not a time, says so, and marks the control invalid', async () => {
    const { host, input, settle } = await render();
    type(input, '25:00');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(input.value).toBe('25:00');
    expect(host.control.value).toBeNull();
    expect(host.problem()?.kind).toBe('invalid');
    expect(host.problem()?.message).toContain('09:30');
    expect(host.control.errors).toEqual({ timeField: { kind: 'invalid' } });
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('judges the bounds but keeps the value, so the caller may explain', async () => {
    const { host, input, settle } = await render();
    host.min.set('10:00');
    host.max.set('18:00');
    await settle();
    type(input, '9:00');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.control.value).toBe('09:00');
    expect(host.problem()?.kind).toBe('min');
    expect(host.problem()?.message).toContain('10:00');
  });

  it('moves by five minutes with the arrow keys, from what is typed when nothing is committed', async () => {
    const { host, input, settle } = await render();
    key(input, 'ArrowUp');
    await settle();
    expect(host.control.value).toBe('09:35');

    type(input, '');
    input.dispatchEvent(new Event('blur'));
    type(input, '9');
    key(input, 'ArrowUp');
    await settle();
    expect(host.control.value).toBe('09:05');
    expect(input.value).toBe('09:05');
  });

  it('steps from the typed text over a committed value, and from the start once the text is emptied', async () => {
    const { host, input, settle } = await render();
    type(input, '14');
    key(input, 'ArrowUp');
    await settle();
    expect(host.control.value).toBe('14:05');
    expect(input.value).toBe('14:05');

    type(input, 'abc');
    key(input, 'ArrowDown');
    await settle();
    expect(host.control.value).toBe('14:00');

    type(input, '');
    key(input, 'ArrowUp');
    await settle();
    expect(host.control.value).toBe('00:00');
  });

  it('drops text that is not a time, its problem and the validator error on reset() and setValue(null)', async () => {
    const { host, input, settle } = await render();
    type(input, 'noon');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.problem()?.kind).toBe('invalid');
    expect(host.control.errors).toEqual({ timeField: { kind: 'invalid' } });

    host.control.reset();
    await settle();
    expect(input.value).toBe('');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(host.problem()).toBeNull();
    expect(host.control.errors).toBeNull();

    host.min.set('10:00');
    await settle();
    host.control.setValue('09:00');
    await settle();
    expect(host.problem()?.kind).toBe('min');
    host.control.setValue(null);
    await settle();
    expect(input.value).toBe('');
    expect(host.problem()).toBeNull();
    expect(host.control.valid).toBe(true);
  });

  it('empties with the text and follows a disabled form control', async () => {
    const { host, input, settle } = await render();
    type(input, '  ');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.control.value).toBeNull();
    expect(host.problem()).toBeNull();

    host.control.disable();
    await settle();
    expect(input.disabled).toBe(true);
  });
});
