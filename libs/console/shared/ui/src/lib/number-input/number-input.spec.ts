import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { provideConsoleI18n } from '@console/shared/i18n';
import { Field } from '../field/field';
import { NumberInput, numberInputValueOf, type NumberInputProblem } from './number-input';

@Component({
  imports: [NumberInput, Field, ReactiveFormsModule],
  template: `
    <tc-field label="Сессий" hint="От 0 до 10" [error]="problem()?.message ?? ''">
      <tc-number-input
        [formControl]="control"
        [min]="0"
        [max]="10"
        [step]="step()"
        [steppers]="steppers()"
        suffix="шт."
        data-testid="sessions"
        [testId]="testId()"
        (problemChange)="problem.set($event)"
      />
    </tc-field>
  `,
})
class Host {
  readonly testId = signal<string | null>(null);
  readonly control = new FormControl<number | null>(4);
  readonly step = signal(1);
  readonly steppers = signal(true);
  readonly problem = signal<NumberInputProblem | null>(null);
}

function type(input: HTMLInputElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function key(target: Element, name: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
}

describe('NumberInput', () => {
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
    const settle = async (): Promise<void> => {
      await fixture.whenStable();
    };
    return { fixture, host: fixture.componentInstance, root, input, settle };
  }

  it('shows the form value, takes the field id and describes itself with the hint and the unit', async () => {
    const { root, input } = await render();
    expect(input.value).toBe('4');
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(root.querySelector('label')?.getAttribute('for')).toBe(input.id);
    const describedBy = input.getAttribute('aria-describedby') ?? '';
    const hint = root.querySelector('.tc-field__hint');
    const suffix = root.querySelector('.tc-number-input__suffix');
    expect(describedBy.split(' ')).toEqual([hint?.id, suffix?.id]);
    expect(suffix?.textContent).toBe('шт.');
  });

  it('reports a typed number at once but judges the bounds only on blur', async () => {
    const { host, input, settle } = await render();
    type(input, '1');
    await settle();
    expect(host.control.value).toBe(1);
    expect(host.problem()).toBeNull();

    type(input, '12');
    await settle();
    expect(host.control.value).toBe(12);
    expect(host.problem()).toBeNull();

    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.problem()?.kind).toBe('max');
    expect(host.control.errors).toEqual({ numberInput: { kind: 'max' } });
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('keeps text that is not a number, says so on blur and clears the value', async () => {
    const { host, input, settle } = await render();
    type(input, 'abc');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(input.value).toBe('abc');
    expect(host.control.value).toBeNull();
    expect(host.problem()?.kind).toBe('invalid');
    expect(host.problem()?.message).toContain('0');
  });

  it('steps with the cells and the arrow keys, stopping at the bounds', async () => {
    const { host, root, input, settle } = await render();
    const more = root.querySelector<HTMLButtonElement>('[data-testid="number-increase"]');
    const fewer = root.querySelector<HTMLButtonElement>('[data-testid="number-decrease"]');
    more?.click();
    await settle();
    expect(host.control.value).toBe(5);
    expect(input.value).toBe('5');

    key(input, 'ArrowDown');
    key(input, 'ArrowDown');
    await settle();
    expect(host.control.value).toBe(3);

    host.control.setValue(10);
    await settle();
    expect(more?.disabled).toBe(true);
    expect(fewer?.disabled).toBe(false);
  });

  it('reads a decimal comma with a fractional step and prints on the step grid', async () => {
    const { host, input, settle } = await render();
    host.step.set(0.5);
    await settle();
    expect(input.getAttribute('inputmode')).toBe('decimal');
    type(input, '2,5');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.control.value).toBe(2.5);
    expect(input.value).toBe('2.5');
    expect(host.problem()).toBeNull();
  });

  it('drops text that is not a number, its problem and the validator error on reset() and setValue(null)', async () => {
    const { host, input, settle } = await render();
    type(input, 'abc');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.problem()?.kind).toBe('invalid');
    expect(host.control.errors).toEqual({ numberInput: { kind: 'invalid' } });

    host.control.reset();
    await settle();
    expect(input.value).toBe('');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(host.problem()).toBeNull();
    expect(host.control.errors).toBeNull();

    type(input, '12');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.problem()?.kind).toBe('max');
    host.control.setValue(null);
    await settle();
    expect(input.value).toBe('');
    expect(host.problem()).toBeNull();
    expect(host.control.valid).toBe(true);
  });

  it('keeps «1.» while a parent writes the reported value straight back, so typing is not interrupted', async () => {
    const { host, input, settle } = await render();
    host.control.setValue(null);
    await settle();
    const echo = host.control.valueChanges.subscribe((value) =>
      host.control.setValue(value, { emitEvent: false }),
    );
    type(input, '1.');
    await settle();
    echo.unsubscribe();
    expect(host.control.value).toBe(1);
    expect(input.value).toBe('1.');
  });

  it('empties with the text and follows a disabled form control', async () => {
    const { host, root, input, settle } = await render();
    type(input, '');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(host.control.value).toBeNull();
    expect(host.problem()).toBeNull();

    host.control.disable();
    await settle();
    expect(input.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[data-testid="number-increase"]')?.disabled).toBe(true);
  });
  it('keeps a value off the step grid as typed on blur, so the text and the step problem agree (#1423 S7)', async () => {
    const { host, input, settle } = await render();
    type(input, '2.5');
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(input.value).toBe('2.5');
    expect(host.control.value).toBe(2.5);
    expect(host.problem()?.kind).toBe('step');
  });

  it('refuses «1,000» in a field of whole numbers instead of reading it as 1, and keeps the text (#1423 S7)', async () => {
    const { fixture, host, input, settle } = await render();
    type(input, '1,000');
    await settle();
    const field = fixture.debugElement.query(By.directive(NumberInput)).componentInstance as NumberInput;
    expect(field.typed()).toBe('1,000');
    expect(field.typedNumber()).toBeNull();
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(input.value).toBe('1,000');
    expect(host.control.value).toBeNull();
    expect(host.problem()?.kind).toBe('invalid');
  });

  it('moves the test id to the text input and hands the host focus to it (#1423 S7)', async () => {
    const { host, root, input, settle } = await render();
    const element = root.querySelector('tc-number-input') as HTMLElement;
    expect(element.hasAttribute('data-testid')).toBe(false);
    expect(input.getAttribute('data-testid')).toBe('sessions');
    host.testId.set('limit-max_turns');
    await settle();
    expect(input.getAttribute('data-testid')).toBe('limit-max_turns');

    expect(element.tabIndex).toBe(-1);
    element.focus();
    expect(document.activeElement).toBe(input);
  });
});

describe('numberInputValueOf', () => {
  it('reads a draft text the way the field does: empty and text that is no number are null', () => {
    expect(numberInputValueOf('42')).toBe(42);
    expect(numberInputValueOf(' 7 ')).toBe(7);
    expect(numberInputValueOf('2,5')).toBe(2.5);
    expect(numberInputValueOf('')).toBeNull();
    expect(numberInputValueOf('  ')).toBeNull();
    expect(numberInputValueOf('abc')).toBeNull();
    expect(numberInputValueOf('1e3')).toBeNull();
  });
});
