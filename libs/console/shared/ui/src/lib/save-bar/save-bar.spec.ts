import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SaveBar } from './save-bar';

@Component({
  imports: [SaveBar],
  template: `<tc-save-bar
    label="Unsaved changes"
    countText="2 changes"
    discardText="Discard"
    reviewText="Review and save"
    [offReason]="offReason()"
    (review)="reviews = reviews + 1"
  />`,
})
class Host {
  readonly offReason = signal<string | null>(null);
  reviews = 0;
}

describe('SaveBar', () => {
  it('is a named region that opens the review, and stays focusable but off with its reason', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const review = el.querySelector<HTMLButtonElement>('[data-testid="save-bar-review"]');

    expect(el.querySelector('tc-save-bar')?.getAttribute('aria-label')).toBe('Unsaved changes');
    expect(el.querySelector('[data-testid="save-bar-count"]')?.textContent?.trim()).toBe('2 changes');
    review?.click();
    expect(fixture.componentInstance.reviews).toBe(1);

    fixture.componentInstance.offReason.set('Offline');
    await fixture.whenStable();
    const reason = el.querySelector('[data-testid="save-bar-reason"]');
    expect(review?.getAttribute('aria-disabled')).toBe('true');
    expect(review?.getAttribute('aria-describedby')).toBe(reason?.id);
    review?.click();
    expect(fixture.componentInstance.reviews).toBe(1);
  });
});
