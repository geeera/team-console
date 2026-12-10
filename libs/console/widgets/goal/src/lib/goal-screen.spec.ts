import { ApplicationInitStatus } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  clearGoal,
  consoleTrackerGoal,
  fullGoal,
  GOAL_FIXTURE_REPO,
  longGoal,
  noSprintGoal,
  partialGoal,
  unreadGoal,
  type GoalReadFailure,
} from '@console/entities/goal';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { GoalDto } from '@shared/contracts';
import { GoalScreen, type GoalScreenProject } from './goal-screen';

const GITHUB: GoalScreenProject = { slug: 'shop', repo: GOAL_FIXTURE_REPO, keyPrefix: null };
const CONSOLE: GoalScreenProject = { slug: 'shop', repo: GOAL_FIXTURE_REPO, keyPrefix: 'TC' };
const NOW = Date.parse('2026-12-10T12:00:00Z');

interface Inputs {
  readonly goal?: GoalDto | null;
  readonly project?: GoalScreenProject;
  readonly status?: 'loading' | 'ready' | 'error';
  readonly failure?: GoalReadFailure | null;
  readonly retryAt?: number | null;
  readonly isOnline?: boolean;
  readonly announcement?: string;
}

async function render(inputs: Inputs): Promise<{ root: HTMLElement; fixture: ComponentFixture<GoalScreen> }> {
  TestBed.configureTestingModule({ providers: [provideConsoleI18n(), provideRouter([])] });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(GoalScreen);
  const ref = fixture.componentRef;
  ref.setInput('project', inputs.project ?? GITHUB);
  ref.setInput('goal', inputs.goal === undefined ? fullGoal : inputs.goal);
  ref.setInput('status', inputs.status ?? (inputs.goal === null ? 'loading' : 'ready'));
  ref.setInput('failure', inputs.failure ?? null);
  ref.setInput('retryAt', inputs.retryAt ?? null);
  ref.setInput('isOnline', inputs.isOnline ?? true);
  ref.setInput('announcement', inputs.announcement ?? '');
  ref.setInput('now', NOW);
  await fixture.whenStable();
  return { root: fixture.nativeElement as HTMLElement, fixture };
}

const text = (element: Element | null | undefined): string =>
  (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
const group = (root: HTMLElement, key: string): HTMLElement | null =>
  root.querySelector(`[data-testid="goal-group"][data-group="${key}"]`);
const failure = (
  kind: GoalReadFailure['failure'],
  retryAfterSeconds: number | null = null,
): GoalReadFailure => ({
  failure: kind,
  retryAfterSeconds,
  settingsUrl: null,
});

describe('GoalScreen (#1324)', () => {
  it('shows every block in reading order with the headings of §9', async () => {
    const { root } = await render({});
    expect(text(root.querySelector('h2'))).toBe('До цели');
    expect([...root.querySelectorAll('h3')].map(text)).toEqual([
      'Спринт',
      'Эпики',
      'Что мешает',
      'Сейчас',
      'Дальше',
      'Расхождения · 4',
    ]);
    expect([...root.querySelectorAll('h4')].map(text)).toEqual([
      'Ждёт вас · 2',
      'Ждёт кого-то вне команды · 1',
      'Ждёт другой задачи · 2',
    ]);
    expect(text(root.querySelector('[data-testid="goal-stamp"]'))).toMatch(/^Обновлено \d{2}:\d{2}$/);
    expect(text(root.querySelector('[data-testid="goal-jump-way"]'))).toBe('Мешает: 5');
    expect(text(root.querySelector('[data-testid="goal-jump-mismatch"]'))).toBe('Расхождений: 4');
    expect(text(root.querySelector('[data-testid="goal-sprint-done"]'))).toBe('Готово: 12 из 20');
    expect(root.querySelector('[data-testid="goal-cache-note"]')).not.toBeNull();
    expect(root.querySelector('ol [data-testid="goal-next-item"]')).not.toBeNull();
  });

  it('says «Задачи не привязаны» for an epic with no linked tasks, with no meter', async () => {
    const { root } = await render({});
    const unlinked = [...root.querySelectorAll('[data-testid="goal-epic"]')].find((row) =>
      text(row).includes('#288'),
    );
    expect(text(unlinked)).toContain('Задачи не привязаны');
    expect(unlinked?.querySelector('tc-meter')).toBeNull();
  });

  it('links an item to its GitHub page in a new tab and says so to a screen reader', async () => {
    const { root } = await render({});
    const link = root.querySelector<HTMLAnchorElement>('[data-testid="goal-way-item"] a');
    expect(link?.getAttribute('href')).toBe('https://github.com/acme/shop/issues/412');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(text(link)).toBe('#412 Выбрать тариф (откроется на GitHub)');
  });

  it('names a dependency’s blocker, and says when it was not read', async () => {
    const { root } = await render({ goal: partialGoal });
    const blockers = [...root.querySelectorAll('[data-testid="goal-blocker"]')].map(text);
    expect(blockers[0]).toBe('ждёт: #398 API счетов (откроется на GitHub)');
    expect(blockers[1]).toBe('какая задача мешает — не прочитано');
    // The count still comes from the list rows: exact, with the note on the names.
    expect(text(group(root, 'dependency')?.querySelector('h4'))).toBe('Ждёт другой задачи · 14');
    expect(text(group(root, 'dependency'))).toContain(
      'Названы не все задачи-блокеры: консоль читает до 12 за раз.',
    );
  });

  it('keeps an untrusted title literal and shows a link that is not GitHub as text', async () => {
    const goal: GoalDto = {
      ...fullGoal,
      inTheWay: {
        ...fullGoal.inTheWay,
        owner: {
          count: 1,
          complete: true,
          items: [
            {
              number: 7,
              key: null,
              title: '<b>x</b> [y](https://evil.example)',
              url: 'https://evil.example/7',
            },
          ],
        },
      },
    };
    const { root } = await render({ goal });
    const row = group(root, 'owner')?.querySelector('[data-testid="goal-item"]');
    expect(row?.tagName).toBe('SPAN');
    expect(text(row)).toBe('#7 <b>x</b> [y](https://evil.example)');
    expect(row?.querySelector('b, a')).toBeNull();
  });

  it('never shows a number for a source that failed, and «не меньше» for one cut short', async () => {
    const { root } = await render({ goal: unreadGoal });
    for (const key of ['owner', 'external', 'dependency']) {
      expect(text(group(root, key)?.querySelector('[data-testid="goal-group-count"]'))).toBe(
        '· не прочитано',
      );
    }
    expect(text(root.querySelector('[data-testid="goal-jump-way"]'))).toBe('Мешает: не прочитано');
    expect(text(root.querySelector('[data-testid="goal-sprint"]'))).toContain('прочитано не всё');
    expect(root.querySelector('[data-testid="goal-sprint-done"]')).toBeNull();
    expect(text(root.querySelector('[data-testid="goal-stamp"]'))).toMatch(/· прочитано не всё$/);
    expect(text(root.querySelector('[data-testid="goal-mismatch-count"]'))).toBe('· не меньше 1');

    const cut: GoalDto = { ...fullGoal, sources: { ...fullGoal.sources, openItems: 'truncated' } };
    const again = await renderAgain(cut);
    expect(text(group(again, 'owner')?.querySelector('[data-testid="goal-group-count"]'))).toBe(
      '· не меньше 2',
    );
    expect(text(group(again, 'owner'))).toContain('прочитано не всё');
  });

  it('never claims «Расхождений нет» on a partial check', async () => {
    const { root } = await render({ goal: partialGoal });
    expect(root.querySelector('[data-testid="goal-mismatch-none"]')).toBeNull();
    expect(text(root.querySelector('[data-testid="goal-mismatch-partial"]'))).toBe(
      'Проверено не всё: часть данных не прочитана.',
    );
    expect(text(root.querySelector('[data-testid="goal-now"]'))).toContain('Задачи команды не прочитаны.');
  });

  it('with no sprint points to the epics and still shows the other blocks', async () => {
    const { root } = await render({ goal: noSprintGoal });
    const sprint = root.querySelector('[data-testid="goal-sprint"]');
    expect(sprint?.getAttribute('data-state')).toBe('none');
    expect(text(sprint)).toContain('Текущего спринта нет');
    expect(text(sprint)).toContain('Пока цель — открытые эпики ниже.');
    for (const block of ['goal-epics', 'goal-way', 'goal-now', 'goal-next', 'goal-mismatch']) {
      expect(root.querySelector(`[data-testid="${block}"]`)).not.toBeNull();
    }
  });

  it('says nothing is in the way only from a full read, and shows the freeze', async () => {
    const { root } = await render({ goal: clearGoal });
    expect(text(root.querySelector('[data-testid="goal-way-none"]'))).toBe('Сейчас ничего не мешает.');
    expect(root.querySelectorAll('[data-testid="goal-group"]')).toHaveLength(0);
    expect(text(root.querySelector('[data-testid="goal-freeze"]'))).toBe(
      'Заморозка перед демо: команда берёт только срочные задачи.',
    );
    expect(text(root.querySelector('[data-testid="goal-mismatch-none"]'))).toBe(
      'Расхождений нет: метки и состояние задач сходятся.',
    );
  });

  it('folds long lists to five and says how many the answer held', async () => {
    const { root, fixture } = await render({ goal: longGoal });
    expect(root.querySelectorAll('[data-testid="goal-epic"]')).toHaveLength(5);
    const more = root.querySelector<HTMLButtonElement>('[data-testid="goal-more-epics"]');
    expect(text(more)).toBe('Показать все эпики: 12');
    expect(more?.getAttribute('aria-expanded')).toBe('false');
    more?.click();
    await fixture.whenStable();
    expect(root.querySelectorAll('[data-testid="goal-epic"]')).toHaveLength(12);
    expect(more?.getAttribute('aria-expanded')).toBe('true');
    expect(text(more)).toBe('Свернуть');

    const owner = group(root, 'owner');
    owner?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click();
    await fixture.whenStable();
    expect(text(owner)).toContain('Показаны 20 из 31.');
  });

  it('on the console tracker uses task keys, opens tasks in place and drops the GitHub note', async () => {
    const { root } = await render({ goal: consoleTrackerGoal, project: CONSOLE });
    const link = group(root, 'owner')?.querySelector<HTMLAnchorElement>('a');
    expect(link?.getAttribute('href')).toBe('/p/shop/t/42');
    expect(link?.getAttribute('target')).toBeNull();
    expect(text(link)).toBe('TC-42 Выбрать тариф');
    expect(root.querySelector('[data-testid="goal-cache-note"]')).toBeNull();
    const job = root.querySelector('[data-testid="goal-job"] a');
    expect(job?.getAttribute('href')).toBe('/p/shop/t/420');
  });

  it('names a job by its role and kind, and an unknown one by its id', async () => {
    const goal: GoalDto = {
      ...fullGoal,
      now: {
        run: null,
        jobs: [
          { role: 'dev', kind: 'task', state: 'running', item: 420 },
          { role: 'astronaut', kind: 'moonwalk', state: 'queued', item: null },
        ],
        complete: true,
      },
    };
    const { root } = await render({ goal });
    const jobs = [...root.querySelectorAll('[data-testid="goal-job"]')].map(text);
    expect(jobs[0]).toBe('Разработчик · Задача разработчика Выполняется #420 (откроется на GitHub)');
    expect(jobs[1]).toBe('astronaut · moonwalk В очереди без задачи');
  });

  it('shows an unknown future rule as «Другое расхождение», never its id', async () => {
    const goal = {
      ...fullGoal,
      discrepancies: {
        total: 1,
        complete: true,
        items: [{ rule: 'session-stalled', item: fullGoal.inTheWay.owner.items[0], sprint: null }],
      },
    } as unknown as GoalDto;
    const { root } = await render({ goal });
    expect(text(root.querySelector('[data-testid="goal-mismatch-item"]'))).toContain('Другое расхождение');
    expect(text(root.querySelector('[data-testid="goal-mismatch"]'))).not.toContain('session-stalled');
  });

  describe('whole-screen states (§5.2)', () => {
    it('loads with the block headings and one spoken line', async () => {
      const { root } = await render({ goal: null, status: 'loading' });
      expect(root.querySelector('[data-testid="goal-loading"]')?.getAttribute('aria-hidden')).toBe('true');
      expect(text(root.querySelector('[role="status"]'))).toBe('Загружаем, что осталось до цели…');
      expect(root.querySelector('[data-testid="goal-refresh"]')).toBeNull();
    });

    it.each([
      [failure('error'), 'error', 'Не удалось загрузить «До цели»'],
      [failure('forbidden'), 'forbidden', 'Этот проект вам недоступен'],
      [failure('offline'), 'offline', 'Нет соединения'],
      [failure('not-installed'), 'not-installed', 'Приложение консоли не установлено в репозиторий'],
      [failure('rate-limited'), 'rate-limited', 'GitHub просит подождать'],
    ] as const)('a first read that failed with %j shows %s', async (failed, kind, title) => {
      const { root } = await render({ goal: null, status: 'error', failure: failed });
      const block = root.querySelector('[data-testid="goal-error"]');
      expect(block?.getAttribute('data-failure')).toBe(kind);
      expect(text(block)).toContain(title);
    });

    it('a 429 says when it tries again, or to try in a minute without a Retry-After', async () => {
      const retryAt = new Date(2026, 11, 10, 14, 35).getTime();
      const { root } = await render({
        goal: null,
        status: 'error',
        failure: failure('rate-limited', 60),
        retryAt,
      });
      expect(text(root.querySelector('[data-testid="goal-error"]'))).toContain('Попробуем снова в 14:35.');
      const manual = await renderState({ goal: null, status: 'error', failure: failure('rate-limited') });
      expect(text(manual.querySelector('[data-testid="goal-error"]'))).toContain('Повторите через минуту.');
    });

    it('keeps the data and shows a banner when a refresh failed', async () => {
      const { root } = await render({ failure: failure('error') });
      expect(root.querySelector('[data-testid="goal-stale"]')?.getAttribute('data-banner')).toBe('stale');
      expect(root.querySelector('[data-testid="goal-way"]')).not.toBeNull();
      const offline = await renderState({ isOnline: false });
      expect(offline.querySelector('[data-testid="goal-stale"]')?.getAttribute('data-banner')).toBe(
        'offline',
      );
      const limited = await renderState({ failure: failure('rate-limited', 120), retryAt: NOW + 120_000 });
      const banner = limited.querySelector('[data-testid="goal-stale"]');
      expect(banner?.getAttribute('data-banner')).toBe('rate-limited');
      expect(text(banner)).toMatch(
        /^GitHub просит подождать\. Показаны данные на \d{2}:\d{2}, обновим в \d{2}:\d{2}\.$/,
      );
    });

    it('speaks the announcement it is given, and nothing else once ready', async () => {
      const quiet = await renderState({});
      expect(text(quiet.querySelector('[role="status"]'))).toBe('');
      const spoken = await renderState({ announcement: 'Обновлено. Мешает: 5. Расхождений: 4.' });
      expect(text(spoken.querySelector('[data-testid="goal-announcement"]'))).toBe(
        'Обновлено. Мешает: 5. Расхождений: 4.',
      );
    });
  });
});

async function renderAgain(goal: GoalDto): Promise<HTMLElement> {
  return renderState({ goal });
}

async function renderState(inputs: Inputs): Promise<HTMLElement> {
  TestBed.resetTestingModule();
  return (await render(inputs)).root;
}
