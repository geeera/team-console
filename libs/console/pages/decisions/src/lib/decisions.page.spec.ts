import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { DECISIONS_URL, decisionEntryFixture } from '@console/entities/decision-log';
import { NOTICES_URL } from '@console/entities/notice';
import { provideConsoleI18n } from '@console/shared/i18n';
import { selectOptionsOf } from '@console/shared/ui/testing';
import type { DecisionLogListDto } from '@shared/contracts';
import { DecisionsPage } from './decisions.page';

describe('DecisionsPage (#1327 S3)', () => {
  async function render(inbox: 'owner' | 'member', decisions: DecisionLogListDto) {
    await TestBed.configureTestingModule({
      imports: [DecisionsPage],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), provideConsoleI18n()],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(DecisionsPage);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    for (const request of http.match((req) => req.url === NOTICES_URL)) {
      if (inbox === 'owner') {
        request.flush({ notices: [], unreadCount: 0 });
      } else {
        request.flush({ type: 'account-owner-only', status: 403 }, { status: 403, statusText: 'Forbidden' });
      }
    }
    for (const request of http.match((req) => req.url.startsWith('/api/v1/projects'))) {
      request.flush([]);
    }
    for (const request of http.match((req) => req.url === DECISIONS_URL)) {
      request.flush(decisions);
    }
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('is titled Decisions and lists the entries with the owner copy', async () => {
    const root = await render('owner', {
      decisions: [decisionEntryFixture()],
      next: null,
      prev: null,
      total: 1,
    });
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Решения');
    expect(root.textContent).toContain('Всё, что вы решили');
    expect(root.querySelectorAll('[data-testid="decision-entry"]')).toHaveLength(1);
    expect(root.textContent).toContain('Ваши слова');
  });

  it('tells a member that nothing of their projects is decided yet, with no owner kinds to filter on', async () => {
    const root = await render('member', { decisions: [], next: null, prev: null, total: 0 });
    expect(root.querySelector('[data-testid="decisions-empty"]')?.textContent).toContain(
      'По вашим проектам решений пока нет',
    );
    const kind = root.querySelector('[data-testid="decisions-filter-kind"]') as HTMLElement;
    expect((await selectOptionsOf(kind)).map((option) => option.value)).toEqual(['', 'scope', 'design']);
  });
});
