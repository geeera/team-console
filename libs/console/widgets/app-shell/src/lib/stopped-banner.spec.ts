import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ProjectsStore } from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { AccountMembershipDto } from '@shared/contracts';
import { StoppedBanner } from './stopped-banner';

const at = new Date().toISOString();
// The shell's lazy chunk, never a static import of it here (#123).
const { ACCOUNT_FIXTURE_ID, AccountStopsStore, membershipFixture, StopWords } =
  await import('@console/entities/account-stop');

describe('StoppedBanner', () => {
  async function show(
    accounts: readonly AccountMembershipDto[],
    slug: string | null = null,
  ): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideConsoleI18n(),
        {
          provide: ProjectsStore,
          useValue: {
            bySlug: (asked: string) => (asked === 'atlas' ? { accountId: ACCOUNT_FIXTURE_ID } : undefined),
          },
        },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const store = TestBed.inject(AccountStopsStore);
    store.memberships.set(accounts);
    const fixture = TestBed.createComponent(StoppedBanner);
    fixture.componentRef.setInput('stops', { store, words: TestBed.inject(StopWords) });
    fixture.componentRef.setInput('slug', slug);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }
  const texts = (root: HTMLElement, id: string): string[] =>
    [...root.querySelectorAll(`[data-testid="${id}"]`)].map((row) =>
      (row.textContent ?? '').replace(/\s+/g, ' ').trim(),
    );

  it('tells an owner on every screen, leads to the stop page and offers no resume', async () => {
    const root = await show([membershipFixture({ stoppedAt: at })]);
    expect(texts(root, 'stopped-banner')).toEqual([
      expect.stringMatching(
        /^Работа остановлена сегодня в \d{2}:\d{2}\. Новые задания не начинаются.*Подробнее$/,
      ),
    ]);
    expect(root.querySelector('a')?.getAttribute('href')).toBe('/stop');
    expect(root.querySelector('button')).toBeNull();
  });

  it('names each stopped account of an owner of several', async () => {
    const root = await show([
      membershipFixture({ stoppedAt: at }),
      membershipFixture({ id: 'second', name: 'Личный' }),
    ]);
    expect(texts(root, 'stopped-banner')).toEqual([
      expect.stringMatching(/^Студия Север: работа остановлена /),
    ]);
  });

  it('tells a member only on that account’s project screens, with no way to the stop page', async () => {
    const member = [membershipFixture({ role: 'member', stoppedAt: at })];
    const root = await show(member, 'atlas');
    expect(texts(root, 'stopped-banner-member')).toEqual([
      expect.stringMatching(/^Владелец аккаунта остановил всю работу /),
    ]);
    expect(root.querySelector('a')).toBeNull();
    for (const slug of [null, 'elsewhere']) {
      TestBed.resetTestingModule();
      expect((await show(member, slug)).textContent?.trim()).toBe('');
    }
  });
});
