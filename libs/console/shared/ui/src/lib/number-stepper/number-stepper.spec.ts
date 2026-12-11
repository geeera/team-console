import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { clampStep, nextOnKey, NumberStepper } from './number-stepper';

describe('nextOnKey', () => {
  it.each([
    ['ArrowUp', 4, 5],
    ['ArrowDown', 4, 3],
    ['PageUp', 4, 9],
    ['PageDown', 4, 0],
    ['Home', 4, 0],
    ['End', 4, 10],
    ['ArrowUp', 10, 10],
    ['ArrowDown', 0, 0],
  ])('%s from %d gives %d within 0…10', (key, value, next) => {
    expect(nextOnKey(key, value, 0, 10)).toBe(next);
  });

  it('leaves other keys alone', () => {
    expect(nextOnKey('Tab', 4, 0, 10)).toBeNull();
  });

  it('keeps a value whole and inside its bounds', () => {
    expect(clampStep(3.6, { min: 0, max: 10 })).toBe(4);
    expect(clampStep(12, { min: 0, max: 10 })).toBe(10);
  });
});

@Component({
  imports: [NumberStepper],
  template: `<tc-number-stepper
    [(value)]="value"
    [min]="0"
    [max]="2"
    label="Sessions"
    [valueText]="value() + ' sessions'"
    decreaseLabel="Fewer"
    increaseLabel="More"
  />`,
})
class Host {
  readonly value = signal(1);
}

describe('NumberStepper', () => {
  it('is a named spin button whose buttons step the bound value and stop at the bounds', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const spin = el.querySelector<HTMLElement>('[role="spinbutton"]');
    const more = el.querySelector<HTMLButtonElement>('[data-testid="stepper-increase"]');
    const fewer = el.querySelector<HTMLButtonElement>('[data-testid="stepper-decrease"]');

    expect(el.querySelector('tc-number-stepper')?.getAttribute('aria-label')).toBe('Sessions');
    expect(spin?.getAttribute('aria-valuetext')).toBe('1 sessions');
    expect(more?.getAttribute('aria-label')).toBe('More');

    more?.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe(2);
    expect(spin?.getAttribute('aria-valuenow')).toBe('2');
    expect(more?.disabled).toBe(true);

    spin?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe(0);
    expect(fewer?.disabled).toBe(true);
  });
});
