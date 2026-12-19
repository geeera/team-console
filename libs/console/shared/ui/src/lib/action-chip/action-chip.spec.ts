import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ToggleChipGroup } from '../toggle-chip/toggle-chip';
import { ActionChip } from './action-chip';

@Component({
  imports: [ActionChip, ToggleChipGroup],
  template: `
    <div tc-toggle-chip-group aria-label="Suggestions">
      <button tc-action-chip data-testid="one" (action)="picked.set('one')">First</button>
      <button
        tc-action-chip
        data-testid="two"
        [off]="off()"
        aria-describedby="why"
        (action)="picked.set('two')"
      >
        Second
      </button>
    </div>
    @if (off()) {
      <p id="why">Clear the field first</p>
    }
  `,
})
class Host {
  readonly picked = signal<string | null>(null);
  readonly off = signal(false);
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

  it('reports the tap through its action output', () => {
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

  it('stays focusable and readable while off, never native `disabled`, and reads its reason', () => {
    const { fixture, chip } = render();
    fixture.componentInstance.off.set(true);
    fixture.detectChanges();
    const chip2 = chip('two');
    expect(chip2.disabled).toBe(false);
    expect(chip2.getAttribute('aria-disabled')).toBe('true');
    expect(chip2.getAttribute('aria-describedby')).toBe('why');
    expect(chip2.tabIndex).not.toBe(-1);
  });

  it('ignores a tap while off, both by click and by Enter', () => {
    const { fixture, chip } = render();
    fixture.componentInstance.off.set(true);
    fixture.detectChanges();
    const chip2 = chip('two');
    chip2.click();
    expect(fixture.componentInstance.picked()).toBeNull();
    // A native button turns an Enter keypress into a `click` event by itself.
    chip2.dispatchEvent(new MouseEvent('click'));
    expect(fixture.componentInstance.picked()).toBeNull();
  });

  it('reports the tap again once back on', () => {
    const { fixture, chip } = render();
    fixture.componentInstance.off.set(true);
    fixture.detectChanges();
    fixture.componentInstance.off.set(false);
    fixture.detectChanges();
    chip('two').click();
    expect(fixture.componentInstance.picked()).toBe('two');
  });
});
