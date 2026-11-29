import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NOTICES_URL, NoticesStore } from '@console/entities/notice';
import { provideConsoleI18n } from '@console/shared/i18n';
import { NoticesPage } from './notices.page';

describe('NoticesPage (#793 slice 5)', () => {
  async function render() {
    await TestBed.configureTestingModule({
      imports: [NoticesPage],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), provideConsoleI18n()],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(NoticesPage);
    await fixture.whenStable();
    return {
      fixture,
      root: fixture.nativeElement as HTMLElement,
      http: TestBed.inject(HttpTestingController),
    };
  }

  it('is titled Notices and reads the inbox on every opening, so a tapped push shows its notice', async () => {
    const { fixture, root, http } = await render();
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Уведомления');
    http.expectOne(NOTICES_URL).flush({ notices: [], unreadCount: 0 });
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="notices-empty"]')).not.toBeNull();

    // A store that already holds the list still reads again for a new page.
    TestBed.createComponent(NoticesPage);
    http.expectOne(NOTICES_URL).flush({ notices: [], unreadCount: 0 });
    expect(TestBed.inject(NoticesStore).status()).toBe('ready');
    http.verify();
  });
});
