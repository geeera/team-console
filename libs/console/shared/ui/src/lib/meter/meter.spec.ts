import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Meter, meterPercent, type MeterTone } from './meter';

describe('meterPercent', () => {
  it('is the whole percentage of value over max', () => {
    expect(meterPercent(2, 3)).toBe(67);
    expect(meterPercent(0, 5)).toBe(0);
    expect(meterPercent(5, 5)).toBe(100);
  });

  it('clamps to 0…100 and reads an empty or invalid max as 0', () => {
    expect(meterPercent(7, 5)).toBe(100);
    expect(meterPercent(-1, 5)).toBe(0);
    expect(meterPercent(3, 0)).toBe(0);
    expect(meterPercent(Number.NaN, 5)).toBe(0);
    expect(meterPercent(1, Number.POSITIVE_INFINITY)).toBe(0);
  });
});

@Component({
  imports: [Meter],
  template: '<tc-meter [value]="value()" [max]="max()" />',
})
class Host {
  readonly value = signal(1);
  readonly max = signal(4);
}

describe('Meter', () => {
  it('is decorative and fills to the ratio', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const meter = (fixture.nativeElement as HTMLElement).querySelector('tc-meter');
    const fill = meter?.querySelector<HTMLElement>('.tc-meter__fill');

    expect(meter?.getAttribute('aria-hidden')).toBe('true');
    expect(fill?.style.inlineSize).toBe('25%');

    fixture.componentInstance.value.set(3);
    await fixture.whenStable();
    expect(fill?.style.inlineSize).toBe('75%');
  });

  it('grows its fill from empty only when asked to appear', async () => {
    const fixture = TestBed.createComponent(AppearHost);
    await fixture.whenStable();
    const fills = (fixture.nativeElement as HTMLElement).querySelectorAll('.tc-meter__fill');

    expect(fills[0]?.classList.contains('tc-meter__fill--appear')).toBe(true);
    expect(fills[1]?.classList.contains('tc-meter__fill--appear')).toBe(false);
  });

  it('is the row meter by default and the thick runway with size lg', async () => {
    const fixture = TestBed.createComponent(SizeHost);
    await fixture.whenStable();
    const meters = (fixture.nativeElement as HTMLElement).querySelectorAll('tc-meter');

    expect(meters[0]?.classList.contains('tc-meter--lg')).toBe(false);
    expect(meters[1]?.classList.contains('tc-meter--lg')).toBe(true);
  });
});

@Component({
  imports: [Meter],
  template: '<tc-meter [value]="1" [max]="2" /><tc-meter size="lg" [value]="1" [max]="2" />',
})
class SizeHost {}

@Component({
  imports: [Meter],
  template: '<tc-meter [value]="1" [max]="2" appear /><tc-meter [value]="1" [max]="2" />',
})
class AppearHost {}

@Component({
  imports: [Meter],
  template: '<tc-meter [value]="1" [max]="2" [tone]="tone()" />',
})
class ToneHost {
  readonly tone = signal<MeterTone>('accent');
}

describe('Meter tone', () => {
  it('marks a warning or a danger fill and none for the plain one', async () => {
    const fixture = TestBed.createComponent(ToneHost);
    await fixture.whenStable();
    const meter = (fixture.nativeElement as HTMLElement).querySelector('tc-meter');
    expect(meter?.className).not.toMatch(/tc-meter--(warning|danger)/);

    fixture.componentInstance.tone.set('warning');
    await fixture.whenStable();
    expect(meter?.classList.contains('tc-meter--warning')).toBe(true);

    fixture.componentInstance.tone.set('danger');
    await fixture.whenStable();
    expect(meter?.classList.contains('tc-meter--danger')).toBe(true);
    expect(meter?.classList.contains('tc-meter--warning')).toBe(false);
  });
});
