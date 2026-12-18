import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ToggleChipGroup } from '../toggle-chip/toggle-chip';
import { ActionChip } from './action-chip';

@Component({
  imports: [ActionChip, ToggleChipGroup],
  template: `
    <div tc-toggle-chip-group aria-label="Suggestions">
      <button tc-action-chip data-testid="one" (click)="picked.set('one')">First</button>
      <button tc-action-chip data-testid="two" (click)="picked.set('two')">Second</button>
    </div>
  `,
})
class Host {
  readonly picked = signal<string | null>(null);
}

function render() {
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const chip = (id: string): HTMLButtonElement =>
    fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;
  return { fixture, chip };
}

describe('ActionChip', () => {
  it('is a plain button named by its words, with no pressed state', () => {
    const { chip } = render();
    expect(chip('one').type).toBe('button');
    expect(chip('one').textContent?.trim()).toBe('First');
    expect(chip('one').hasAttribute('aria-pressed')).toBe(false);
    expect(chip('one').classList).toContain('tc-chip-pill');
  });

  it('reports the tap through the host button', () => {
    const { fixture, chip } = render();
    chip('two').click();
    expect(fixture.componentInstance.picked()).toBe('two');
  });

  it('sits in a named group', () => {
    const { fixture } = render();
    const group = fixture.nativeElement.querySelector('[tc-toggle-chip-group]') as HTMLElement;
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Suggestions');
  });
});
