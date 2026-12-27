import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { NOTICES_READ_ALL_URL, NOTICES_URL, noticeReadUrl, NoticesStore } from '@console/entities/notice';
import { PROJECTS_URL, ProjectsStore } from '@console/entities/project';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { AccountNoticeDto, AccountNoticeListDto } from '@shared/contracts';
import { NOTICE_RUNNERS_URL, NoticeList } from './notice-list';

@Component({ template: '' })
class Blank {}

const ACCOUNT = '01M6YSNJ000000000000000001';
const idOf = (n: number): string => `01M6YSNJ0000000000000000${String(n).padStart(2, '0')}`;

const notice = (n: number, overrides: Partial<AccountNoticeDto> = {}): AccountNoticeDto => ({
  id: idOf(n),
  accountId: ACCOUNT,
  kind: 'runner.scope_serving',
  payload: { projectSlug: 'storify', trigger: 'created', runnerCount: 2 },
  createdAt: `2026-11-20T${String(10 + n).padStart(2, '0')}:00:00.000Z`,
  readAt: null,
  ...overrides,
});

const problem = (status: number, slug: string) => ({
  body: { type: `https://team-console/problems/${slug}`, title: 'x', status },
  init: { status, statusText: 'Refused' },
});

describe('NoticeList (#793 slice 5)', () => {
  let fixture: ComponentFixture<NoticeList>;
  let http: HttpTestingController;

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const byTestId = (id: string): HTMLElement | null => root().querySelector(`[data-testid="${id}"]`);
  const cards = (): HTMLElement[] => [...root().querySelectorAll<HTMLElement>('[data-testid="notice-card"]')];

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  }

  async function render(): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [NoticeList],
      providers: [
        provideRouter([{ path: '**', component: Blank }]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    http = TestBed.inject(HttpTestingController);
    const projects = TestBed.inject(ProjectsStore).ready();
    http.expectOne(PROJECTS_URL).flush([
      {
        slug: 'storify',
        repo: 'g/storify',
        displayName: 'Storify',
        routineId: null,
        addedAt: '2026-09-29T00:00:00Z',
        archivedAt: null,
      },
    ]);
    await projects;
    fixture = TestBed.createComponent(NoticeList);
    await fixture.whenStable();
  }

  async function load(list: AccountNoticeListDto): Promise<void> {
    await render();
    const read = TestBed.inject(NoticesStore).refresh();
    http.expectOne(NOTICES_URL).flush(list);
    await read;
    await settle();
  }

  afterEach(() => http.verify());

  it('shows the loading row until the first read answers', async () => {
    await render();
    void TestBed.inject(NoticesStore).refresh();
    await fixture.whenStable();
    expect(byTestId('notices-loading')?.textContent).toContain('Загружаем уведомления…');
    http.expectOne(NOTICES_URL).flush({ notices: [], unreadCount: 0 });
    await settle();
  });

  it('lists the notices in the Worker’s order with their copy, the project’s name and the runner count', async () => {
    await load({
      notices: [
        notice(5, { payload: { projectSlug: 'storify', trigger: 'subscription', runnerCount: 3 } }),
        notice(1, {
          readAt: '2026-11-21T00:00:00.000Z',
          payload: { projectSlug: 'gone', trigger: 'created', runnerCount: 1 },
        }),
      ],
      unreadCount: 1,
    });

    const [first, second] = cards();
    expect(first?.dataset['read']).toBe('false');
    expect(first?.querySelector('h3')?.textContent).toContain('Не прочитано');
    expect(first?.querySelector('h3')?.textContent).toContain(
      'Проект перешёл на подписку: его теперь обслуживают общие раннеры',
    );
    expect(first?.querySelector('[data-testid="notice-body"]')?.textContent).toContain(
      'Проект «Storify» теперь обслуживают раннеры с доступом ко всем проектам аккаунта: 3.',
    );
    // A project the console does not list (archived, say) is named by its slug.
    expect(second?.dataset['read']).toBe('true');
    expect(second?.querySelector('h3')?.textContent).not.toContain('Не прочитано');
    expect(second?.querySelector('[data-testid="notice-body"]')?.textContent).toContain('«gone»');
    expect(second?.querySelector('[data-testid="notice-mark-read"]')).toBeNull();
    expect(byTestId('notices-mark-all')?.textContent).toContain('Отметить всё прочитанным');
  });

  it('names the projects of an enrolled or re-scoped all runner, and how many more (#1085)', async () => {
    await load({
      notices: [
        notice(5, {
          kind: 'runner.scope_widened',
          payload: { trigger: 'enrolled', projectSlugs: ['gone', 'storify'], projectCount: 2 },
        }),
        notice(1, {
          kind: 'runner.scope_widened',
          payload: { trigger: 'rescoped', projectSlugs: ['storify'], projectCount: 4 },
        }),
      ],
      unreadCount: 2,
    });

    const [enrolled, rescoped] = cards();
    expect(enrolled?.querySelector('h3')?.textContent).toContain(
      'Подключён раннер с доступом ко всем проектам',
    );
    expect(enrolled?.querySelector('[data-testid="notice-body"]')?.textContent).toContain(
      'Теперь он обслуживает проекты: gone, Storify.',
    );
    expect(rescoped?.querySelector('h3')?.textContent).toContain('Раннеру открыт доступ ко всем проектам');
    expect(rescoped?.querySelector('[data-testid="notice-body"]')?.textContent).toContain(
      'Теперь он обслуживает проекты: Storify и ещё 3.',
    );
  });

  it('says that work was stopped and resumed, and leads to the stop page instead of the runners (#1559)', async () => {
    await load({
      notices: [
        notice(2, { kind: 'account.stop', payload: { trigger: 'resumed' } }),
        notice(1, { kind: 'account.stop', payload: { trigger: 'stopped' } }),
      ],
      unreadCount: 2,
    });
    const [resumed, stopped] = cards();
    expect(resumed?.querySelector('h3')?.textContent).toContain('Работа возобновлена');
    expect(stopped?.querySelector('h3')?.textContent).toContain('Вся работа остановлена');
    expect(stopped?.querySelector('[data-testid="notice-body"]')?.textContent).toContain(
      'новые не начнутся, пока владелец аккаунта не возобновит работу',
    );
    for (const card of [resumed, stopped]) {
      expect([...(card?.querySelectorAll('a') ?? [])].map((link) => link.getAttribute('href'))).toEqual([
        '/stop',
      ]);
    }
    expect(stopped?.querySelector('[data-testid="notice-mark-read"]')).not.toBeNull();
  });

  it('says that a runner refused a repository, and what to do about it (#1612)', async () => {
    await load({
      notices: [
        notice(2, {
          kind: 'runner.repository_refused',
          payload: { projectSlug: 'storify', trigger: 'repository-changed' },
        }),
      ],
      unreadCount: 1,
    });
    const [card] = cards();
    expect(card?.querySelector('h3')?.textContent).toContain('Раннер не принял репозиторий проекта');
    expect(card?.querySelector('[data-testid="notice-body"]')?.textContent).toContain(
      'примите репозиторий на компьютере',
    );
    const codes = [...(card?.querySelectorAll('[data-testid="copy-code-text"]') ?? [])].map(
      (code) => code.textContent,
    );
    expect(codes).toHaveLength(2);
    for (const code of codes) {
      expect(code).toMatch(/^sudo .* repository accept storify g\/storify$/);
    }
  });

  it('puts a burst under one heading with its count', async () => {
    await load({
      notices: [
        notice(1, { createdAt: '2026-11-20T10:00:30.000Z' }),
        notice(2, { createdAt: '2026-11-20T10:00:10.000Z' }),
        notice(3, { createdAt: '2026-11-20T10:00:00.000Z' }),
      ],
      unreadCount: 3,
    });
    const burst = root().querySelector('section');
    expect(burst?.querySelector('h2')?.textContent?.trim()).toBe('3 уведомления за минуту');
    expect(burst?.getAttribute('aria-labelledby')).toBe(burst?.querySelector('h2')?.id);
    expect(burst?.querySelectorAll('[data-testid="notice-card"]')).toHaveLength(3);
  });

  it('marks one notice read: the row turns read and its button goes', async () => {
    await load({ notices: [notice(1), notice(2)], unreadCount: 2 });
    (cards()[0]?.querySelector('[data-testid="notice-mark-read"]') as HTMLButtonElement).click();
    http.expectOne(noticeReadUrl(idOf(1))).flush('', { status: 204, statusText: 'No Content' });
    await settle();

    expect(cards()[0]?.dataset['read']).toBe('true');
    expect(cards()[0]?.querySelector('[data-testid="notice-mark-read"]')).toBeNull();
    expect(TestBed.inject(NoticesStore).unreadCount()).toBe(1);
  });

  it('opening the runners from a notice marks it read and goes to Settings › Runners', async () => {
    await load({ notices: [notice(1)], unreadCount: 1 });
    const link = cards()[0]?.querySelector('a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe(NOTICE_RUNNERS_URL);
    link.click();
    http.expectOne(noticeReadUrl(idOf(1))).flush('', { status: 204, statusText: 'No Content' });
    await settle();
    expect(TestBed.inject(Router).url).toBe(NOTICE_RUNNERS_URL);
    expect(cards()[0]?.dataset['read']).toBe('true');
  });

  it('marks everything read, then the action goes away', async () => {
    await load({ notices: [notice(1), notice(2)], unreadCount: 2 });
    byTestId('notices-mark-all')?.click();
    http.expectOne(NOTICES_READ_ALL_URL).flush({ marked: 2 });
    await settle();
    expect(cards().every((card) => card.dataset['read'] === 'true')).toBe(true);
    expect(byTestId('notices-mark-all')).toBeNull();
  });

  it('says so when a mark fails and leaves the notice unread', async () => {
    await load({ notices: [notice(1)], unreadCount: 1 });
    byTestId('notices-mark-all')?.click();
    const { body, init } = problem(500, 'internal');
    http.expectOne(NOTICES_READ_ALL_URL).flush(body, init);
    await settle();
    expect(byTestId('notices-mark-failed')?.getAttribute('role')).toBe('alert');
    expect(cards()[0]?.dataset['read']).toBe('false');
  });

  it('is the empty line when there are no notices, with nothing to mark', async () => {
    await load({ notices: [], unreadCount: 0 });
    expect(byTestId('notices-empty')?.textContent).toContain('Новых уведомлений нет');
    expect(byTestId('notices-mark-all')).toBeNull();
  });

  it('shows the error with Try again, which reads the inbox again', async () => {
    await render();
    const store = TestBed.inject(NoticesStore);
    const read = store.refresh();
    const { body, init } = problem(500, 'internal');
    http.expectOne(NOTICES_URL).flush(body, init);
    await read;
    await settle();
    const block = byTestId('notices-error') as HTMLElement;
    // #1549: a state title carries no full stop; the retry button says what to do.
    expect(block.querySelector('.tc-state-block__title')?.textContent?.trim()).toBe(
      'Не удалось загрузить уведомления',
    );

    (block.querySelector('button') as HTMLButtonElement).click();
    http.expectOne(NOTICES_URL).flush({ notices: [notice(1)], unreadCount: 1 });
    await settle();
    expect(cards()).toHaveLength(1);
  });

  it('keeps the list when a refresh fails and offers to try again', async () => {
    await load({ notices: [notice(1)], unreadCount: 1 });
    const refresh = TestBed.inject(NoticesStore).refresh();
    http.expectOne(NOTICES_URL).flush(null, { status: 0, statusText: 'Unknown Error' });
    await refresh;
    await settle();
    expect(byTestId('notices-refresh-failed')).not.toBeNull();
    expect(cards()).toHaveLength(1);
  });

  it('tells a member the list is for account owners instead of an empty inbox', async () => {
    await render();
    const read = TestBed.inject(NoticesStore).refresh();
    const { body, init } = problem(403, 'account-owner-only');
    http.expectOne(NOTICES_URL).flush(body, init);
    await read;
    await settle();
    expect(byTestId('notices-forbidden')?.textContent).toContain(
      'Уведомления видят только владельцы аккаунта',
    );
    expect(byTestId('notices-empty')).toBeNull();
  });
});
