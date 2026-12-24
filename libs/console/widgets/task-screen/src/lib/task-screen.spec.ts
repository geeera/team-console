import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NetworkStatus } from '@console/shared/api';
import { provideConsoleI18n } from '@console/shared/i18n';
import { memoryPersistedStateStorage, PERSISTED_STATE_STORAGE } from '@console/shared/persisted-state';
import { attachmentFixture, LIMITS_FIXTURE } from '@console/entities/attachment';
import { jobFixture, queuedJobFixture } from '@console/entities/job';
import type { ItemDto, JobDto, ProjectCostDto } from '@shared/contracts';
import { TaskScreen } from './task-screen';

const BASE = '/api/v1/projects/team-console';
const ITEM: ItemDto = {
  key: 'TC-7',
  number: 7,
  kind: 'bug',
  status: 'approved',
  severity: null,
  tier: 'standard',
  sprint: 3,
  title: 'Answer not saved on a slow network',
  body: 'Repro steps',
  queue: { position: 2, total: 3 },
  labels: [],
  flags: ['mobile'],
  state: 'open',
  closedAt: null,
  closedReason: null,
  createdBy: { kind: 'job', name: 'pm' },
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
  version: 2,
  source: 'import',
  sourceUrl: 'https://github.com/geeera/team-console/issues/7',
};
const SPRINTS = {
  sprints: [
    {
      number: 3,
      title: 'Sprint 03',
      dueOn: '2026-11-13',
      state: 'open',
      description: '',
      createdAt: 'x',
      closedAt: null,
    },
  ],
};

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

function setup(online = true, ownsAccount = false) {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideConsoleI18n(),
      provideRouter([]),
      { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage() },
      { provide: NetworkStatus, useValue: { online: signal(online) } },
    ],
  });
  const fixture = TestBed.createComponent(TaskScreen);
  fixture.componentRef.setInput('slug', 'team-console');
  fixture.componentRef.setInput('number', 7);
  fixture.componentRef.setInput('projectName', 'team-console');
  fixture.componentRef.setInput('ownsAccount', ownsAccount);
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement, http: TestBed.inject(HttpTestingController) };
}

async function answerLoad(
  http: HttpTestingController,
  item: ItemDto | null,
  jobs: readonly JobDto[] = [],
  cost: ProjectCostDto | null = null,
): Promise<void> {
  const read = http.expectOne(`${BASE}/items/7`);
  if (item === null) {
    read.flush({ type: 'x', title: 'x', status: 404 }, { status: 404, statusText: 'Not Found' });
  } else {
    read.flush(item);
  }
  http.expectOne(`${BASE}/sprints`).flush(SPRINTS);
  await settle();
  if (item === null) {
    return;
  }
  http.expectOne((r) => r.url === `${BASE}/items/7/events`).flush({ events: [], next: null });
  http
    .expectOne((r) => r.url === `${BASE}/items/7/comments`)
    .flush({
      comments: [
        {
          id: 1,
          kind: 'comment',
          author: { kind: 'job', name: 'dev' },
          body: 'Repro on 3G',
          createdAt: '2026-11-02T10:00:00Z',
          source: 'console',
          sourceUrl: null,
        },
      ],
      next: null,
    });
  http.expectOne((r) => r.url === `${BASE}/items/7/decisions`).flush({ decisions: [], next: null });
  http.expectOne((r) => r.url === `${BASE}/items/7/asks`).flush({ asks: [], next: null });
  http
    .expectOne((r) => r.url === `${BASE}/jobs`)
    .flush({ jobs, nextCursor: null, runnerAvailability: 'ready', canRunNow: true });
  await settle();
  // Only the owner's screen reads the cost, once the task's own reads are in; a member's never asks (#1326).
  if (cost !== null) {
    http.expectOne((r) => r.url === `${BASE}/cost`).flush(cost);
  }
  await settle();
}

describe('TaskScreen', () => {
  it('shows the owner what the task cost, and a member no cost row (#1326, #1562)', async () => {
    const owner = setup(true, true);
    await answerLoad(owner.http, ITEM, [], {
      usd: 12.4,
      jobs: 7,
      missing: 0,
      running: 0,
      byFamily: { build: 9.1, check: 3.3 },
      pricing: 'api-estimate',
      detail: null,
    });
    owner.fixture.detectChanges();
    const row = owner.root.querySelector('[data-testid="task-cost"]');
    const text = row?.textContent?.replace(/\s+/g, ' ');
    expect(text).toContain('12,40 $ по ценам API');
    expect(text).toContain('7 запусков');
  });

  it('drops the cost at once when the task or the ownership changes, before the new reads answer (#1562)', async () => {
    const cost: ProjectCostDto = {
      usd: 12.4,
      jobs: 7,
      missing: 0,
      running: 0,
      byFamily: { build: 9.1, check: 3.3 },
      pricing: 'api',
      detail: null,
    };
    const { fixture, root, http } = setup(true, true);
    await answerLoad(http, ITEM, [], cost);
    const row = (): Element | null => root.querySelector('[data-testid="task-cost"]');
    fixture.detectChanges();
    expect(row()).not.toBeNull();

    fixture.componentRef.setInput('ownsAccount', false);
    fixture.detectChanges();
    expect(row()).toBeNull();

    fixture.componentRef.setInput('ownsAccount', true);
    fixture.detectChanges();
    http.expectOne((r) => r.url === `${BASE}/cost`).flush(cost);
    await settle();
    fixture.detectChanges();
    expect(row()).not.toBeNull();

    fixture.componentRef.setInput('number', 8);
    fixture.detectChanges();
    expect(row()).toBeNull();
    http.match(() => true);
  });

  it('asks for no cost of a task left while its history was being read', async () => {
    const { fixture, http } = setup(true, true);
    http.expectOne(`${BASE}/items/7`).flush(ITEM);
    http.expectOne(`${BASE}/sprints`).flush(SPRINTS);
    await settle();
    const history = http.match((r) => /\/(events|comments|decisions|asks|jobs)$/.test(r.url));
    expect(history).toHaveLength(5);
    fixture.componentRef.setInput('number', 8);
    fixture.detectChanges();
    history.forEach((read) => read.flush(null, { status: 500, statusText: 'x' }));
    await settle();
    http.expectNone((r) => r.url === `${BASE}/cost`);
    http.match(() => true);
  });

  it('never reads the cost for a member, so no row and no 403', async () => {
    const member = setup();
    await answerLoad(member.http, ITEM);
    member.fixture.detectChanges();
    member.http.expectNone((r) => r.url === `${BASE}/cost`);
    expect(member.root.querySelector('[data-testid="task-cost"]')).toBeNull();
  });

  it('shows the task: h1, ledger with pickers, the old GitHub link, details and history', async () => {
    const { fixture, root, http } = setup();
    expect(root.textContent).toContain('Загружаем задачу…');
    await answerLoad(http, ITEM);
    fixture.detectChanges();
    expect(root.querySelector('h2')?.textContent?.trim()).toBe(ITEM.title);
    expect(root.querySelector('[data-testid="pick-status"]')?.getAttribute('aria-label')).toBe(
      'Статус: Одобрено',
    );
    expect(root.querySelector('[data-testid="pick-kind"]')?.getAttribute('aria-label')).toBe('Тип: Ошибка');
    expect(root.querySelector('[data-testid="pick-sprint"]')?.getAttribute('aria-label')).toBe(
      'Спринт: Sprint 03 — текущий',
    );
    expect(root.querySelector('[data-testid="task-queue"]')?.textContent).toContain('2-я из 3 в «Одобрено»');
    expect(
      root.querySelector('a[href="https://github.com/geeera/team-console/issues/7"]')?.textContent,
    ).toContain('#7');
    expect(root.querySelector('[data-testid="task-history"]')?.textContent).toContain('Repro on 3G');
    expect(root.querySelector('[data-testid="comment-field"]')).not.toBeNull();
  });

  it('links the History to the decision log filtered to this task (#1445)', async () => {
    const { fixture, root, http } = setup();
    await answerLoad(http, ITEM);
    fixture.detectChanges();
    const link = root.querySelector('[data-testid="task-decision-log"]');
    const href = new URL(link?.getAttribute('href') ?? '', 'http://x');
    expect(href.pathname).toBe('/decisions');
    expect(href.searchParams.get('item')).toBe(String(ITEM.number));
    expect(href.searchParams.get('project')).toBe('team-console');
    expect(link?.getAttribute('aria-label')).toBe(`Решения по ${ITEM.key} в журнале`);
  });

  it('names who works the task from its jobs and History, never «Автор» (#1259)', async () => {
    const { fixture, root, http } = setup();
    await answerLoad(http, ITEM, [jobFixture({ role: 'reviewer', items: [7] })]);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="task-assignee"]')?.textContent?.trim()).toBe('Ревьюер');
    expect(root.querySelector('[data-testid="task-assignee-when"]')?.textContent?.trim()).toBe(
      'в работе сейчас',
    );
    expect(root.querySelector('[data-testid="task-assignee-glyph"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="task-from-glyph"]')).toBeNull();
  });

  it('says under «Исполнитель» why the task’s queued job waits (#1326)', async () => {
    const { fixture, root, http } = setup();
    await answerLoad(http, ITEM, [
      queuedJobFixture({
        items: [7],
        held: { reason: 'team-cap', until: null, cap: 2, runnerId: null },
      }),
      queuedJobFixture({ items: [8], held: { reason: 'plan-cap', until: null, cap: 4, runnerId: null } }),
    ]);
    fixture.detectChanges();
    const line = root.querySelector('[data-testid="job-held"]');
    expect(line?.getAttribute('data-reason')).toBe('team-cap');
    expect(line?.textContent).toContain('Ждёт места: в команде до 2 задач сразу');
    expect(root.querySelectorAll('[data-testid="job-held"]')).toHaveLength(1);
  });

  it('names the last role when no job holds the task: the dev who commented', async () => {
    const { fixture, root, http } = setup();
    await answerLoad(http, ITEM);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="task-assignee"]')?.textContent?.trim()).toBe('Разработчик');
    expect(root.querySelector('[data-testid="task-assignee-when"]')?.textContent?.trim()).toBe(
      'последний шаг',
    );
  });

  it('says there is no such task and links the board', async () => {
    const { fixture, root, http } = setup();
    await answerLoad(http, null);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="task-not-found"] h2')?.textContent).toContain(
      'Задачи #7 нет в team-console',
    );
  });

  it('offline after load keeps the task and turns every write off with the reason', async () => {
    const { fixture, root, http } = setup(false);
    await answerLoad(http, ITEM);
    fixture.detectChanges();
    expect(root.querySelector('#tc-task-off')?.textContent).toContain('Нет сети');
    for (const selector of [
      '[data-testid="item-edit"]',
      '[data-testid="pick-status"]',
      '[data-testid="comment-send"]',
    ]) {
      const control = root.querySelector(selector);
      expect(control?.getAttribute('aria-disabled')).toBe('true');
      expect(control?.getAttribute('aria-describedby')).toContain('tc-task-off');
    }
  });

  describe('files (#1555)', () => {
    const PHOTO = attachmentFixture({ name: 'photo.jpg' });
    const REPORT = attachmentFixture({
      id: '01KD0000000000000000000002',
      name: 'report.pdf',
      mediaType: 'application/pdf',
      kind: 'pdf',
    });
    const FILES = `${BASE}/items/7/attachments`;

    it('puts each file where it was sent, and gives a member no way to change them', async () => {
      const { fixture, root, http } = setup();
      await answerLoad(http, ITEM);
      http.expectOne(`${BASE}/attachments/limits`).flush(LIMITS_FIXTURE);
      await settle();
      http.expectOne(FILES).flush({
        attachments: [
          { ...PHOTO, frames: [] },
          { ...REPORT, frames: [] },
        ],
        placements: [
          { attachmentId: PHOTO.id, commentId: null },
          { attachmentId: REPORT.id, commentId: 1 },
        ],
      });
      await settle();
      fixture.detectChanges();
      const own = root.querySelector('[data-testid="task-files"]');
      expect(own?.querySelector('img')?.getAttribute('alt')).toBe('photo.jpg');
      expect(own?.textContent).not.toContain('report.pdf');
      expect(root.querySelector('[data-testid="task-history"]')?.textContent).toContain('report.pdf');
      expect(root.querySelector('[data-testid="attachment-menu"]')).toBeNull();
      expect(root.querySelector('[data-testid="attach-button"]')).toBeNull();
    });

    it('never asks for a list where files are off, or when that is not known', async () => {
      const { fixture, root, http } = setup();
      await answerLoad(http, ITEM);
      http.expectOne(`${BASE}/attachments/limits`).flush(null, { status: 503, statusText: 'x' });
      await settle();
      fixture.detectChanges();
      http.expectNone(FILES);
      expect(root.querySelector('[data-testid="task-files"]')).toBeNull();
    });
  });
});
