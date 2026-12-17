import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import { NumberField } from './number-field';

@Component({
  imports: [NumberField],
  template: `
    <tc-team-number
      path="budget.monthly_usd"
      label="Бюджет"
      suffix="USD"
      rangeText="От 1 до 1000"
      [value]="value()"
      [min]="1"
      [max]="1000"
      [allowEmpty]="allowEmpty()"
      [epoch]="epoch()"
      (valueChange)="emitted.push($event); value.set($event)"
      (typedInvalid)="invalid.push($event)"
    />
  `,
})
class Host {
  readonly value = signal<number | null>(300);
  readonly allowEmpty = signal(true);
  readonly epoch = signal(0);
  readonly emitted: (number | null)[] = [];
  readonly invalid: boolean[] = [];
}

describe('NumberField (#1423 S7: the kit NumberInput)', () => {
  let fixture: ComponentFixture<Host>;

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n()] });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
  });

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const input = (): HTMLInputElement =>
    root().querySelector('[data-testid="input-budget.monthly_usd"]') as HTMLInputElement;
  const type = async (text: string): Promise<void> => {
    input().value = text;
    input().dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
  };

  it('is the kit number field named by its label, with the unit read after it and the 422 anchor on its host', () => {
    expect(input().closest('tc-number-input')?.getAttribute('data-control')).toBe('budget.monthly_usd');
    expect(input().value).toBe('300');
    expect(root().querySelector(`label[for="${input().id}"]`)?.textContent).toContain('Бюджет');
    const unit = root().querySelector('.tc-number-input__suffix');
    expect(unit?.textContent?.trim()).toBe('USD');
    expect(input().getAttribute('aria-describedby')?.split(' ')).toContain(unit?.id);
  });

  it('sends a whole number in range at once, as a number', async () => {
    await type('250');
    expect(fixture.componentInstance.emitted).toEqual([250]);
    expect(fixture.componentInstance.invalid).toEqual([]);
  });

  it('sends an emptied field as null («no limit») only when empty is allowed', async () => {
    await type('');
    expect(fixture.componentInstance.emitted).toEqual([null]);

    fixture.componentInstance.value.set(300);
    fixture.componentInstance.allowEmpty.set(false);
    await fixture.whenStable();
    fixture.componentInstance.emitted.length = 0;
    await type('');
    expect(fixture.componentInstance.emitted).toEqual([]);
    expect(fixture.componentInstance.invalid.at(-1)).toBe(true);
  });

  it('never sends text that is no number as «no limit», nor a value out of range or a fraction', async () => {
    for (const text of ['abc', '0', '1001', '12.5']) {
      await type(text);
      expect(input().value).toBe(text);
      expect(input().getAttribute('aria-invalid')).toBe('true');
      expect(root().textContent).toContain('От 1 до 1000');
    }
    expect(fixture.componentInstance.emitted).toEqual([]);
    // Reported once as it appears; it stays until the text is fixed.
    expect(fixture.componentInstance.invalid).toEqual([true]);
  });

  it('steps with ↑/↓ inside the range and sends each step', async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await fixture.whenStable();
    expect(fixture.componentInstance.emitted).toEqual([301]);
    expect(input().value).toBe('301');
  });

  it('drops typed text on Discard (a new epoch) even when the value did not change', async () => {
    await type('abc');
    fixture.componentInstance.epoch.set(1);
    await fixture.whenStable();
    expect(input().value).toBe('300');
    expect(input().getAttribute('aria-invalid')).toBeNull();
    expect(root().textContent).not.toContain('От 1 до 1000');
    expect(fixture.componentInstance.invalid).toEqual([true, false]);
  });

  const blur = async (): Promise<void> => {
    input().dispatchEvent(new Event('blur'));
    await fixture.whenStable();
  };

  it.each(['0', '500000', '1,000'])(
    'keeps %j and its error after blur, the saved value untouched, until it is fixed (QA on #1500)',
    async (text) => {
      await type(text);
      await blur();
      expect(input().value).toBe(text);
      expect(input().getAttribute('aria-invalid')).toBe('true');
      expect(root().textContent).toContain('От 1 до 1000');
      expect(fixture.componentInstance.value()).toBe(300);
      expect(fixture.componentInstance.emitted).toEqual([]);
      expect(fixture.componentInstance.invalid).toEqual([true]);

      await type('7');
      await blur();
      expect(input().value).toBe('7');
      expect(input().getAttribute('aria-invalid')).toBeNull();
      expect(root().textContent).not.toContain('От 1 до 1000');
      expect(fixture.componentInstance.emitted).toEqual([7]);
      expect(fixture.componentInstance.invalid).toEqual([true, false]);
    },
  );

  it.each(['$500', 'abc'])(
    'judges %j typed into an empty budget (the value already null): an error, never «no limit» (QA on #1500)',
    async (text) => {
      await type('');
      await blur();
      expect(fixture.componentInstance.value()).toBeNull();
      fixture.componentInstance.emitted.length = 0;

      await type(text);
      expect(fixture.componentInstance.invalid).toEqual([true]);
      await blur();
      expect(input().value).toBe(text);
      expect(input().getAttribute('aria-invalid')).toBe('true');
      expect(root().textContent).toContain('От 1 до 1000');
      expect(fixture.componentInstance.emitted).toEqual([]);

      await type('');
      expect(fixture.componentInstance.invalid).toEqual([true, false]);
      expect(root().textContent).not.toContain('От 1 до 1000');
    },
  );
});
