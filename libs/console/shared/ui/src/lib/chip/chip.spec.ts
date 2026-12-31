import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Chip } from './chip';

@Component({
  imports: [Chip],
  template: `
    <tc-chip data-testid="icon" tone="warning" icon="alert" dot>Не от команды</tc-chip>
    <tc-chip data-testid="dot" tone="warning" dot>На паузе</tc-chip>
  `,
})
class Host {}

function chipOf(testId: string): HTMLElement {
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const chip = (fixture.nativeElement as HTMLElement).querySelector(`[data-testid="${testId}"]`);
  if (!(chip instanceof HTMLElement)) {
    throw new Error(`no chip ${testId}`);
  }
  return chip;
}

describe('Chip', () => {
  it('draws its icon before the word, hidden from a screen reader, in place of the dot', () => {
    const chip = chipOf('icon');
    const icon = chip.querySelector('tc-icon');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(chip.querySelector('.tc-chip__dot')).toBeNull();
    expect(chip.firstElementChild).toBe(icon);
    expect(chip.textContent?.trim()).toBe('Не от команды');
  });

  it('keeps the dot when it has no icon', () => {
    const chip = chipOf('dot');
    expect(chip.querySelector('tc-icon')).toBeNull();
    expect(chip.querySelector('.tc-chip__dot')).not.toBeNull();
  });
});
