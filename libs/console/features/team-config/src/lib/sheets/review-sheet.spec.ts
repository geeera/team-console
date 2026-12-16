import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { DIALOG_DATA, DialogRef } from '@console/shared/ui';
import { ReviewSheet, type ReviewSheetData } from './review-sheet';

const testId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);

function setup(data: ReviewSheetData): {
  fixture: ComponentFixture<ReviewSheet>;
  el: HTMLElement;
  t: (key: string) => string;
} {
  TestBed.configureTestingModule({
    providers: [
      provideConsoleI18n(),
      { provide: DialogRef, useValue: { close: vi.fn(), disableClose: false } },
      { provide: DIALOG_DATA, useValue: data },
    ],
  });
  const fixture = TestBed.createComponent(ReviewSheet);
  fixture.detectChanges();
  const transloco = TestBed.inject(TranslocoService);
  return { fixture, el: fixture.nativeElement as HTMLElement, t: (key) => transloco.translate(key) };
}

// #1446: the owner's free-text reason is readable by every member (#1428 left the revision document itself open),
// so the field carries a hint that says so, wired the same way every other field's hint is (`aria-describedby`).
describe('ReviewSheet — the reason field names that members read it (#1446)', () => {
  it('shows the hint and describes the textarea with it', () => {
    const { el, t } = setup({ rows: [], save: vi.fn() });
    const hint = el.querySelector('.tc-field__hint');
    expect(hint?.textContent?.trim()).toBe(t('teamConfig.review.reasonHint'));
    const textarea = testId(el, 'review-reason') as HTMLTextAreaElement;
    expect(textarea.getAttribute('aria-describedby')).toContain(hint?.id ?? '__missing__');
  });
});
