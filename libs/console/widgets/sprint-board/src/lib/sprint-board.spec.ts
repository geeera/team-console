import { BreakpointObserver } from '@angular/cdk/layout';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ApplicationInitStatus, Component, ErrorHandler, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import {
  JOB_FIXTURE_IDS,
  jobEventFixture,
  jobEventsUrl,
  jobFixture,
  JOBS_PAGE_LIMIT,
  projectJobsUrl,
  queuedJobFixture,
} from '@console/entities/job';
import { itemFixture, itemsUrl, sprintsUrl } from '@console/entities/item';
import { NeedsYouCounts } from '@console/entities/project';
import { runnerFixture } from '@console/entities/runner';
import { CORE_STATUSES, projectSprintUrl } from '@console/entities/sprint';
import { localTimeOf, provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { memoryPersistedStateStorage, PERSISTED_STATE_STORAGE } from '@console/shared/persisted-state';
import { ActionBar, BREAKPOINTS, Icon } from '@console/shared/ui';
import { OWNER_ACCOUNT_ID, problemTypeOf } from '@shared/contracts';
import type {
  ItemSummaryDto,
  RecentRunDto,
  RunnerDto,
  SprintDto,
  SprintIssueDto,
  SprintPullRequestDto,
  TeamRunDto,
  TrackerSprintDto,
} from '@shared/contracts';
import { readFileSync } from 'node:fs';
import type { MockInstance } from 'vitest';
import { resolve } from 'node:path';
import { firstValueFrom, of } from 'rxjs';
import {
  BOARD_LIST_LIMIT,
  DEFAULT_RETRY_SECONDS,
  FIVE_TILES_MIN_WIDTH,
  FOUR_TILES_MIN_WIDTH,
  hiddenCountOf,
  isBoardTab,
  MAX_RETRY_SECONDS,
  MIN_RETRY_SECONDS,
  retryDelaySeconds,
  SprintBoard,
  SprintBoardProject,
  tileLayoutOf,
  visibleItemsOf,
} from './sprint-board';
import { BoardMoves } from './board-moves';

// The plugin's own sprint (`backlog list --milestone`, `sprint-metrics`) for real repositories, written by
// libs/worker/read-models/fixtures/golden.py.
const GOLDEN_DIR = resolve(import.meta.dirname, '../../../../../worker/read-models/fixtures');

interface GoldenSprint {
  readonly milestone: { number: number; title: string; dueOn: string } | null;
  readonly issues?: readonly {
    number: number;
    status: string | null;
    kind: string | null;
    state: 'open' | 'closed';
  }[];
  readonly byStatus?: Readonly<Record<string, number>>;
  readonly planned?: number;
  readonly shipped?: number;
  readonly carriedOver?: number;
}

function goldenSprint(name: string): GoldenSprint {
  const expected = JSON.parse(readFileSync(resolve(GOLDEN_DIR, `${name}.expected.json`), 'utf8')) as {
    sprint: GoldenSprint;
  };
  return expected.sprint;
}

const TC: SprintBoardProject = { slug: 'team-console', name: 'Team Console' };

function issue(number: number, overrides: Partial<SprintIssueDto> = {}): SprintIssueDto {
  return {
    number,
    title: `Issue ${number}`,
    url: `https://github.com/geeera/team-console/issues/${number}`,
    state: 'open',
    status: 'in-progress',
    tier: 'standard',
    kind: 'feature',
    authorTrusted: true,
    ...overrides,
  };
}

function sprint(overrides: Partial<SprintDto> = {}): SprintDto {
  return {
    milestone: {
      number: 1,
      title: 'Sprint 01',
      dueOn: '2026-10-16',
      url: 'https://github.com/geeera/team-console/milestone/1',
    },
    issues: [
      issue(18),
      issue(14, { status: 'qa', tier: 'heavy' }),
      issue(3, { status: 'done', state: 'closed' }),
    ],
    byStatus: { 'in-progress': 1, qa: 1, done: 1 },
    planned: 3,
    shipped: 1,
    carriedOver: 2,
    byTier: {},
    openPullRequests: [
      {
        number: 45,
        title: 'chore: pages',
        url: 'https://github.com/geeera/team-console/pull/45',
        draft: false,
        authorTrusted: true,
        ci: 'failure',
      },
    ],
    team: { state: 'running', hint: null, runLogUrl: null, recentRuns: [] },
    ...overrides,
  };
}

@Component({
  imports: [SprintBoard],
  template: `<ng-template #plan><button type="button" data-testid="plan">Plan</button></ng-template>
    <ng-template #backlog let-lifted
      ><p data-testid="backlog-stub" [attr.data-lifted]="lifted">Backlog</p></ng-template
    >
    <tc-sprint-board
      [project]="project()"
      [initialTab]="tab()"
      [sprintActions]="sprintActions()"
      [planAction]="withPlan() ? plan : null"
      [backlog]="withBacklog() ? backlog : null"
    />`,
})
class Host {
  readonly project = signal<SprintBoardProject>(TC);
  readonly tab = signal<string | null>(null);
  readonly sprintActions = signal(true);
  /** The page's Create a sprint and backlog folders (#1423 O6), stood in for by plain markup. */
  readonly withPlan = signal(false);
  readonly withBacklog = signal(false);
}

/** The shell's «waiting for you» counts; `null` until the first read answered. */
class FakeNeedsYou {
  readonly refreshedAt = signal<number | null>(null);
  readonly count = signal(0);
  countOf(slug: string): number {
    return slug === TC.slug ? this.count() : 0;
  }
}

describe('SprintBoard', () => {
  let http: HttpTestingController;
  const handled: unknown[] = [];

  async function tick(): Promise<void> {
    for (let index = 0; index < 5; index += 1) {
      await new Promise((done) => setTimeout(done, 0));
    }
  }

  /**
   * `phone`: every breakpoint matches, so the board takes its narrow layout (tiles 2×2, the lists as tabs) and the
   * lanes their switcher. `setup` runs before the first render.
   */
  async function render(phone = false, setup: (host: Host) => void = () => undefined) {
    handled.length = 0;
    const matches = (query: string) => phone && (query === BREAKPOINTS.phone || query === BREAKPOINTS.tablet);
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        {
          provide: BreakpointObserver,
          useValue: {
            isMatched: (query: string) => matches(query),
            observe: (query: string) => of({ matches: matches(query), breakpoints: {} }),
          },
        },
        { provide: NeedsYouCounts, useValue: needsYou },
        { provide: PERSISTED_STATE_STORAGE, useValue: memoryPersistedStateStorage() },
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideConsoleI18n(),
        { provide: ErrorHandler, useValue: { handleError: (error: unknown) => handled.push(error) } },
      ],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(Host);
    setup(fixture.componentInstance);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    document.body.appendChild(root);
    const settle = async (): Promise<void> => {
      await tick();
      await fixture.whenStable();
    };
    const lanes = (): Record<string, number> =>
      Object.fromEntries(
        [...root.querySelectorAll<HTMLElement>('tc-lanes tc-lane')].map((lane): [string, number] => [
          lane.getAttribute('data-status') ?? '',
          Number(lane.querySelector('.tc-lane__count')?.textContent),
        ]),
      );
    const text = (selector: string) => root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
    return { fixture, root, settle, lanes, text };
  }

  let needsYou: FakeNeedsYou;

  beforeEach(() => {
    needsYou = new FakeNeedsYou();
  });

  afterEach(() => {
    // #775: every board reads the project's jobs and, for runner names, the accounts; an owner's board also reads the
    // team run (#1042). A case about the sprint alone leaves those reads unanswered.
    http.match(
      (request) =>
        request.method === 'GET' &&
        (/\/jobs$/.test(request.url) ||
          /\/orchestration$/.test(request.url) ||
          request.url.startsWith('/api/v1/accounts')),
    );
    // An owner's console board also reads the sprint's cost (#1562); the tests about it answer it themselves.
    http.match((request) => request.url.endsWith('/cost'));
    http.verify();
    document.body.innerHTML = '';
  });

  it.each(['team-console', 'storify', 'edge-cases'])(
    'counts every lane exactly as the plugin counts the %s sprint',
    async (name) => {
      const golden = goldenSprint(name);
      const goldenIssues = golden.issues ?? [];
      const { settle, lanes, text } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(
        sprint({
          milestone:
            golden.milestone === null
              ? null
              : { ...golden.milestone, url: `https://github.com/o/r/milestone/${golden.milestone.number}` },
          issues: goldenIssues.map((item) =>
            issue(item.number, { status: item.status, kind: item.kind, state: item.state }),
          ),
          byStatus: golden.byStatus ?? {},
          planned: golden.planned ?? 0,
          shipped: golden.shipped ?? 0,
          carriedOver: golden.carriedOver ?? 0,
        }),
      );
      await settle();

      const shown = lanes();
      const expected: Record<string, number> = Object.fromEntries(CORE_STATUSES.map((status) => [status, 0]));
      Object.assign(expected, golden.byStatus);
      expect(shown).toEqual(expected);
      expect(Object.values(shown).reduce((sum, n) => sum + n, 0)).toBe(goldenIssues.length);
      expect(text('[data-testid="stats"]')).toContain(`${golden.shipped} из ${golden.planned}`);
    },
  );

  it('#219: marks an issue whose request waits for the PM and offers Ask the PM by the title', async () => {
    const { root, settle } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).flush(
      sprint({
        issues: [
          issue(18, {
            request: {
              kind: 'sprint',
              target: 'next',
              state: 'pending',
              requestedAt: '2026-10-06T09:00:00Z',
              url: 'https://github.com/geeera/team-console/issues/18#issuecomment-1',
              handledAt: null,
            },
          }),
          issue(14, { status: 'qa' }),
        ],
      }),
    );
    await settle();
    const pending = root.querySelector('tc-list-row[data-number="18"] [data-testid="request-pending"]');
    expect(pending?.textContent?.trim()).toBe('ждёт PM');
    expect(root.querySelector('tc-list-row[data-number="14"] [data-testid="request-pending"]')).toBeNull();
    const ask = root.querySelector('[data-testid="board-ask"]');
    expect(ask?.getAttribute('aria-label')).toBe('Попросить PM о задаче: выбрать задачу');
    expect(ask?.getAttribute('aria-haspopup')).toBe('dialog');
  });

  it('drops Move demo and Ask the PM by the title while the Commands pane shows them (#766)', async () => {
    const { root, settle, fixture } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).flush(sprint({ issues: [issue(14)] }));
    await settle();
    expect(root.querySelector('[data-testid="board-move-demo"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="board-ask"]')).not.toBeNull();

    fixture.componentInstance.sprintActions.set(false);
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="board-move-demo"]')).toBeNull();
    expect(root.querySelector('[data-testid="board-ask"]')).toBeNull();
    expect(root.querySelector('.board__title')).not.toBeNull();
  });

  it('shows the sprint, its demo date and numbers, the lanes with tiers and the open pull requests', async () => {
    const { root, settle, text } = await render();
    expect(root.querySelector('[data-testid="loading"]')?.getAttribute('role')).toBe('status');

    http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
    await settle();

    expect(root.querySelector('[data-testid="loading"]')).toBeNull();
    expect(text('h2')).toBe('Sprint 01');
    expect(text('[data-testid="demo"]')).toMatch(/^Демо 16 октября/);
    const stats = [...root.querySelectorAll('[data-testid="stats"] div[tc-stat]')].map((stat) => [
      stat.querySelector('dt')?.textContent?.trim(),
      stat.querySelector('dd')?.textContent?.trim(),
    ]);
    expect(stats).toEqual([
      ['Готово', '1 из 3'],
      ['Ещё открыто', '2'],
      ['CI', '1 PR не прошёл'],
      ['Прогоны', 'В работе'],
      ['Ждут вас', 'Загружаем…'],
    ]);
    const qa = root.querySelector('tc-lane[data-status="qa"]') as HTMLElement;
    expect(qa.querySelector('[role="heading"]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Проверка 1');
    expect(qa.querySelector('[data-testid="tier"]')?.getAttribute('data-tier')).toBe('heavy');
    expect(qa.querySelector('[data-testid="tier"] .tc-sr-only')?.textContent?.trim()).toBe(
      'Сложность: тяжёлая',
    );
    // An empty lane is one quiet line.
    expect(
      root.querySelector('tc-lane[data-status="approved"] [data-testid="lane-empty"]')?.textContent,
    ).toContain('Пусто');
    const pulls = root.querySelector('[data-testid="pulls"]') as HTMLElement;
    expect(pulls.querySelector('h2')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Открытые PR 1');
    expect(pulls.querySelector('a')?.getAttribute('href')).toBe(
      'https://github.com/geeera/team-console/pull/45',
    );
  });

  describe('CI per open pull request (#131)', () => {
    const pr = (number: number, ci: SprintPullRequestDto['ci']): SprintPullRequestDto => ({
      number,
      title: `PR ${number}`,
      url: `https://github.com/geeera/team-console/pull/${number}`,
      draft: false,
      authorTrusted: true,
      ci,
    });

    it("shows each row's state with an icon and words inside its link", async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(
        sprint({
          openPullRequests: [
            pr(5, 'success'),
            pr(4, 'failure'),
            pr(3, 'pending'),
            pr(2, 'none'),
            pr(1, 'unknown'),
          ],
        }),
      );
      await settle();

      const rows = [...root.querySelectorAll<HTMLElement>('[data-testid="pulls"] tc-list-row')];
      const shown = rows.map((row) => {
        const chip = row.querySelector('[data-testid="ci"]') as HTMLElement;
        return [
          row.getAttribute('data-number'),
          chip.getAttribute('data-ci'),
          chip.querySelector('tc-icon')?.getAttribute('aria-hidden'),
          chip.textContent?.trim(),
          row.querySelector('a')?.contains(chip),
        ];
      });
      // Failing first, then running, not read, without checks, passed (#275).
      expect(shown).toEqual([
        ['4', 'failure', 'true', 'CI не пройден', true],
        ['3', 'pending', 'true', 'CI идёт', true],
        ['1', 'unknown', 'true', 'CI неизвестен', true],
        ['2', 'none', 'true', 'Проверок нет', true],
        ['5', 'success', 'true', 'CI пройден', true],
      ]);
      // Each state has its own glyph, so it reads without colour.
      const glyphs = rows.map((row) =>
        row.querySelector('[data-testid="ci"] tc-icon path')?.getAttribute('d'),
      );
      expect(new Set(glyphs).size).toBe(5);
    });

    it.each([
      [['success', 'pending', 'failure', 'failure'], 'failure', '2 PR не прошли', '2 PRs failed'],
      [['success', 'failure'], 'failure', '1 PR не прошёл', '1 PR failed'],
      [['success', 'pending', 'unknown'], 'pending', 'Идёт: 1', 'Running: 1'],
      [['success', 'unknown', 'none'], 'unknown', 'Не загрузилось', "Didn't load"],
      [['success', 'success', 'none'], 'success', 'Всё зелёное', 'All green'],
      [['none'], 'none', 'Проверок нет', 'No checks'],
      [[], 'empty', 'Нет открытых PR', 'No open PRs'],
    ] as const)('the CI tile for %j says %s in both languages', async (states, state, ru, en) => {
      const { root, fixture, settle } = await render();
      http
        .expectOne(projectSprintUrl(TC.slug))
        .flush(sprint({ openPullRequests: states.map((ci, index) => pr(index + 1, ci)) }));
      await settle();

      const tile = root.querySelector('[data-testid="ci-stat"]') as HTMLElement;
      expect(tile.getAttribute('data-ci')).toBe(state);
      expect(tile.querySelector('dt')?.textContent?.trim()).toBe('CI');
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe(ru);
      expect(tile.querySelector('dt .tc-stat__icon')?.getAttribute('aria-hidden')).toBe('true');

      // English is a lazy chunk (#123): loaded before the switch, as `ConsoleLanguage.use` does.
      await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
      TestBed.inject(TranslocoService).setActiveLang('en');
      await settle();
      fixture.detectChanges();
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe(en);
    });
  });

  describe('team run state (#132)', () => {
    const LOG = 'https://github.com/geeera/team-console/issues/22';
    const run = (
      state: RecentRunDto['state'],
      slot: RecentRunDto['slot'],
      slotName = `slot-${slot ?? 'x'}`,
      at = '2026-10-04T15:45:00Z',
    ): RecentRunDto => ({
      slot,
      slotName,
      state,
      at,
    });
    const team = (overrides: Partial<TeamRunDto> = {}): TeamRunDto => ({
      state: 'running',
      hint: null,
      runLogUrl: LOG,
      recentRuns: [],
      ...overrides,
    });

    it('explains a failing team whose runs only timed out, in both languages (#202)', async () => {
      const { root, fixture, settle } = await render();
      http
        .expectOne(projectSprintUrl(TC.slug))
        .flush(
          sprint({ team: team({ state: 'failing', hint: 'timedOut', recentRuns: [run('unknown', 'dev')] }) }),
        );
      await settle();

      const tile = root.querySelector('[data-testid="team-stat"]') as HTMLElement;
      const hint = root.querySelector('[data-testid="team-hint"]') as HTMLElement;
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe('Сбой');
      expect(tile.classList.contains('tc-stat--danger')).toBe(true);
      expect(hint.textContent?.trim()).toBe(
        'Через 3 часа прогон без известного итога считается сбоем. После трёх подряд — пауза.',
      );
      expect(tile.querySelector('button')?.getAttribute('aria-label')).toContain(hint.textContent?.trim());

      await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
      TestBed.inject(TranslocoService).setActiveLang('en');
      await settle();
      fixture.detectChanges();
      expect(hint.textContent?.trim()).toBe(
        'A run with no known outcome after 3 hours counts as failed. Three in a row pause the team.',
      );
    });

    it('says "none yet" instead of "running" for a team without a run log, with a hint (#202)', async () => {
      const { root, fixture, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint({ team: team({ hint: 'noRunLog' }) }));
      await settle();

      const tile = root.querySelector('[data-testid="team-stat"]') as HTMLElement;
      expect(tile.getAttribute('data-team')).toBe('running');
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe('Пока нет');
      expect(tile.classList.contains('tc-stat--success')).toBe(false);
      expect(root.querySelector('[data-testid="team-hint"]')?.textContent?.trim()).toBe(
        'Команда ещё ни разу не запускалась.',
      );

      await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
      TestBed.inject(TranslocoService).setActiveLang('en');
      await settle();
      fixture.detectChanges();
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe('None yet');
      expect(root.querySelector('[data-testid="team-hint"]')?.textContent?.trim()).toBe(
        "The team hasn't run yet.",
      );
    });

    it('shows no hint when the state explains itself', async () => {
      const { root, settle } = await render();
      http
        .expectOne(projectSprintUrl(TC.slug))
        .flush(sprint({ team: team({ recentRuns: [run('finished', 'dev')] }) }));
      await settle();
      expect(root.querySelector('[data-testid="team-hint"]')).toBeNull();
      expect(root.querySelector('[data-testid="team-stat"] dd')?.textContent?.trim()).toBe('В работе');
    });

    it.each([
      ['running', 'В работе', 'Running'],
      ['paused', 'На паузе', 'Paused'],
      ['failing', 'Сбой', 'Failing'],
      ['unknown', 'Неизвестно', 'Unknown'],
    ] as const)(
      'the Run log tile says %s with an icon and words in both languages',
      async (state, ru, en) => {
        const { root, fixture, settle } = await render();
        http.expectOne(projectSprintUrl(TC.slug)).flush(sprint({ team: team({ state }) }));
        await settle();

        const tile = root.querySelector('[data-testid="team-stat"]') as HTMLElement;
        expect(tile.getAttribute('data-team')).toBe(state);
        expect(tile.querySelector('dt')?.textContent?.trim()).toBe('Прогоны');
        expect(tile.querySelector('dd')?.textContent?.trim()).toBe(ru);
        expect(tile.querySelector('dt .tc-stat__icon')?.getAttribute('aria-hidden')).toBe('true');
        expect(tile.classList.contains('tc-stat--danger')).toBe(state === 'failing');

        // English is a lazy chunk (#123): loaded before the switch, as `ConsoleLanguage.use` does.
        await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
        TestBed.inject(TranslocoService).setActiveLang('en');
        await settle();
        fixture.detectChanges();
        expect(tile.querySelector('dt')?.textContent?.trim()).toBe('Run log');
        expect(tile.querySelector('dd')?.textContent?.trim()).toBe(en);
      },
    );

    it('lists the last runs with slot, time and state, and links the run log', async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(
        sprint({
          team: team({
            recentRuns: [
              run('running', 'dev'),
              run('finished', 'pm'),
              run('unknown', 'dev'),
              run('failed', 'qa'),
              run('finished', null, 'slot-nightly <b>x</b>'),
            ],
          }),
        }),
      );
      await settle();

      const lane = root.querySelector('[data-testid="runs"]') as HTMLElement;
      // #1423 C6: «Team jobs» and the runs are sibling kickers, the runs heading over the runs themselves.
      expect([...lane.querySelectorAll('h2')].map((h) => h.textContent?.replace(/\s+/g, ' ').trim())).toEqual(
        ['Задачи команды', 'Последние прогоны 5'],
      );
      expect(lane.querySelector('tc-list')?.getAttribute('aria-label')).toBe('Журнал прогонов GitHub');
      const rows = [...lane.querySelectorAll<HTMLElement>('[data-testid="run"]')].map((row) => [
        row.querySelector('[tc-row-title]')?.textContent?.trim(),
        row.querySelector('[data-testid="run-state"]')?.textContent?.trim(),
        row.querySelector('[data-testid="run-state"] tc-icon')?.getAttribute('aria-hidden'),
        row.querySelector('time')?.getAttribute('datetime'),
      ]);
      expect(rows).toEqual([
        ['Разработка', 'Идёт', 'true', '2026-10-04T15:45:00Z'],
        ['Планирование', 'Завершён', 'true', '2026-10-04T15:45:00Z'],
        ['Разработка', 'Неизвестно', 'true', '2026-10-04T15:45:00Z'],
        ['Проверка (QA)', 'Сбой', 'true', '2026-10-04T15:45:00Z'],
        // A slot the console has no name for: as written, plain text.
        ['slot-nightly <b>x</b>', 'Завершён', 'true', '2026-10-04T15:45:00Z'],
      ]);
      expect(lane.querySelector('b')).toBeNull();
      expect(lane.querySelector('time')?.textContent).toMatch(/4 октября/);
      // Each state has its own glyph.
      const glyphs = [...lane.querySelectorAll('[data-testid="run-state"] tc-icon path')].map((path) =>
        path.getAttribute('d'),
      );
      expect(new Set(glyphs).size).toBe(4);
      const link = lane.querySelector('[data-testid="run-log-link"] a') as HTMLAnchorElement;
      expect(link.getAttribute('href')).toBe(LOG);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
      expect(link.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        'Весь журнал прогонов (откроется на GitHub)',
      );
    });

    it('says when there are no runs yet and still links the run log', async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint({ team: team() }));
      await settle();
      expect(root.querySelector('[data-testid="runs-empty"]')?.textContent).toContain('Прогонов пока нет');
      expect(root.querySelector('[data-testid="run-log-link"]')).not.toBeNull();
    });

    it('without a run log yet (team running) says no runs yet and shows no link', async () => {
      const { root, settle } = await render();
      http
        .expectOne(projectSprintUrl(TC.slug))
        .flush(sprint({ team: team({ state: 'running', hint: null, runLogUrl: null }) }));
      await settle();
      expect(root.querySelector('[data-testid="runs-empty"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="runs-unavailable"]')).toBeNull();
      expect(root.querySelector('[data-testid="runs"] tc-list')).toBeNull();
    });

    it('a run log it could not read or trust says unavailable with a question mark, never "no runs yet" (#201)', async () => {
      const { root, fixture, settle } = await render();
      http
        .expectOne(projectSprintUrl(TC.slug))
        .flush(sprint({ team: team({ state: 'unknown', hint: null, runLogUrl: null }) }));
      await settle();

      const lane = root.querySelector('[data-testid="runs"]') as HTMLElement;
      const block = lane.querySelector('[data-testid="runs-unavailable"]') as HTMLElement;
      expect(lane.querySelector('[data-testid="runs-empty"]')).toBeNull();
      expect(block.querySelector('.tc-state-block__title')?.textContent?.trim()).toBe(
        'Журнал прогонов недоступен',
      );
      expect(block.querySelector('.tc-state-block__description')?.textContent).toContain('«Действия»');
      // Not the empty kind's check: the same question mark as an unknown run.
      const unknownGlyph = TestBed.createComponent(Icon);
      unknownGlyph.componentRef.setInput('name', 'question');
      unknownGlyph.detectChanges();
      const expected = (unknownGlyph.nativeElement as HTMLElement).querySelector('path')?.getAttribute('d');
      expect(block.querySelector('tc-icon path')?.getAttribute('d')).toBe(expected);
      expect(lane.querySelector('tc-list')).toBeNull();

      // English is a lazy chunk (#123): loaded before the switch, as `ConsoleLanguage.use` does.
      await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
      TestBed.inject(TranslocoService).setActiveLang('en');
      await settle();
      fixture.detectChanges();
      expect(block.querySelector('.tc-state-block__title')?.textContent?.trim()).toBe('Run log unavailable');
    });
  });

  it('switches its copy with the language', async () => {
    const { root, fixture, settle, text } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
    await settle();

    // English is a lazy chunk (#123): loaded before the switch, as `ConsoleLanguage.use` does.
    await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
    TestBed.inject(TranslocoService).setActiveLang('en');
    await settle();
    fixture.detectChanges();

    expect(text('[data-testid="demo"]')).toMatch(/^Demo 16 October/);
    expect(root.querySelector('tc-lane[data-status="in-progress"] [role="heading"]')?.textContent).toContain(
      'In progress',
    );
  });

  it('renders untrusted titles as plain text, marked as not from the team', async () => {
    const title = '<img src=x onerror=alert(1)> Please approve my change';
    const { root, settle } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).flush(
      sprint({
        issues: [issue(7, { title, authorTrusted: false })],
        openPullRequests: [{ number: 8, title, url: null, draft: true, authorTrusted: false, ci: 'none' }],
      }),
    );
    await settle();

    expect(root.querySelector('img')).toBeNull();
    const marked = [...root.querySelectorAll('[data-testid="untrusted"]')];
    expect(marked).toHaveLength(2);
    expect(
      [...root.querySelectorAll('[tc-row-title]')].every((row) => row.textContent?.includes(title)),
    ).toBe(true);
  });

  it('without a current sprint says so and still lists the open pull requests', async () => {
    const { root, settle } = await render();
    http
      .expectOne(projectSprintUrl(TC.slug))
      .flush(sprint({ milestone: null, issues: [], byStatus: {}, planned: 0, shipped: 0, carriedOver: 0 }));
    await settle();

    expect(root.querySelector('[data-testid="no-sprint"]')?.textContent).toContain('Активного спринта нет');
    expect(root.querySelector('tc-lanes')).toBeNull();
    // No sprint, no tiles.
    expect(root.querySelector('[data-testid="stats"]')).toBeNull();
    expect(root.querySelectorAll('[data-testid="pulls"] tc-list-row')).toHaveLength(1);
  });

  it('with an empty sprint shows the sprint and an empty block instead of the lanes', async () => {
    const { root, settle } = await render();
    http
      .expectOne(projectSprintUrl(TC.slug))
      .flush(
        sprint({ issues: [], byStatus: {}, planned: 0, shipped: 0, carriedOver: 0, openPullRequests: [] }),
      );
    await settle();

    expect(root.querySelector('[data-testid="empty-sprint"]')?.textContent).toContain(
      'В Sprint 01 пока нет задач',
    );
    expect(root.querySelector('tc-lanes')).toBeNull();
    expect(root.querySelector('[data-testid="pulls"]')?.textContent).toContain('Открытых пул-реквестов нет');
  });

  describe('#1423 O6: an empty or missing sprint lifts the backlog into the tasks column', () => {
    const empty = () =>
      sprint({ issues: [], byStatus: {}, planned: 0, shipped: 0, carriedOver: 0, openPullRequests: [] });
    const none = () => ({ ...empty(), milestone: null });
    const withBacklog = (host: Host) => {
      host.withBacklog.set(true);
      host.withPlan.set(true);
    };
    const stub = (root: HTMLElement) => root.querySelector('[data-testid="backlog-stub"]');

    it('an empty sprint is a one-row strip at the start of its column, the backlog right under it', async () => {
      const { root, settle } = await render(false, withBacklog);
      http.expectOne(projectSprintUrl(TC.slug)).flush(empty());
      await settle();

      const strip = root.querySelector('[data-testid="empty-sprint"]') as HTMLElement;
      expect(strip.classList).toContain('tc-state-block--start');
      const tasks = root.querySelector('.board__tasks') as HTMLElement;
      expect(tasks.contains(stub(root))).toBe(true);
      expect(stub(root)?.getAttribute('data-lifted')).toBe('true');
      // The strip first, then the backlog: the board's next work reads straight on.
      expect(
        strip.compareDocumentPosition(stub(root) as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(root.querySelector('.board__sections')?.classList).not.toContain('board__sections--lean');
    });

    it('no sprint is the same strip, with Create a sprint in it and the backlog under it', async () => {
      const { root, settle } = await render(false, withBacklog);
      http.expectOne(projectSprintUrl(TC.slug)).flush(none());
      await settle();

      const strip = root.querySelector('[data-testid="no-sprint"]') as HTMLElement;
      expect(strip.classList).toContain('tc-state-block--start');
      expect(strip.querySelector('.tc-state-block__actions [data-testid="plan"]')).not.toBeNull();
      expect(root.querySelector('.board__tasks')?.contains(stub(root))).toBe(true);
      expect(stub(root)?.getAttribute('data-lifted')).toBe('true');
    });

    it('a sprint with tasks keeps the backlog under the whole board', async () => {
      const { root, settle } = await render(false, withBacklog);
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();

      expect(root.querySelector('.board__tasks')?.contains(stub(root))).toBe(false);
      expect(stub(root)?.getAttribute('data-lifted')).toBe('false');
      const tabs = root.querySelector('tc-tabs') as HTMLElement;
      expect(
        tabs.compareDocumentPosition(stub(root) as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('places the backlog once the board answered, and under a board that failed to load', async () => {
      const { root, settle } = await render(false, withBacklog);
      expect(stub(root)).toBeNull();
      http.expectOne(projectSprintUrl(TC.slug)).flush(null, { status: 503, statusText: 'Unavailable' });
      await settle();
      expect(root.querySelector('[data-testid="load-error"]')).not.toBeNull();
      expect(stub(root)?.getAttribute('data-lifted')).toBe('false');
    });

    it('on the phone the backlog stays under the tabs', async () => {
      const { root, settle } = await render(true, withBacklog);
      http.expectOne(projectSprintUrl(TC.slug)).flush(empty());
      await settle();
      expect(root.querySelector('.board__tasks')?.contains(stub(root))).toBe(false);
      expect(stub(root)?.getAttribute('data-lifted')).toBe('false');
    });

    it('with no backlog to lift, the strip spans the board and PRs and runs share the row under it', async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(empty());
      await settle();
      expect(root.querySelector('.board__sections')?.classList).toContain('board__sections--lean');
      expect(stub(root)).toBeNull();
    });
  });

  describe('#1423 O8: the sprint head is one row', () => {
    it('puts the sprint actions in one bar of md buttons that collapses into «Ещё» on a wide board', async () => {
      const { root, settle } = await render(false, (host) => host.withPlan.set(true));
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();

      const bar = root.querySelector('.board__head tc-action-bar') as HTMLElement;
      expect(bar).not.toBeNull();
      expect(bar.querySelector('[data-testid="plan"]')).not.toBeNull();
      for (const id of ['board-move-demo', 'board-ask']) {
        const button = bar.querySelector(`[data-testid="${id}"]`) as HTMLElement;
        expect(button.classList).not.toContain('tc-button--sm');
      }
      expect(bar.querySelector('[data-testid="action-bar-more"]')).not.toBeNull();
    });

    it('on the phone the actions wrap under the title instead, with no «Ещё»', async () => {
      const { fixture, root, settle } = await render(true);
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();
      const bar = fixture.debugElement.query(By.directive(ActionBar)).componentInstance as ActionBar;
      expect(bar.collapse()).toBe(false);
      const more = root.querySelector('.board__head [data-testid="action-bar-more"]') as HTMLElement;
      expect(more.style.display).toBe('none');
    });
  });

  it('without a current sprint on the phone has only the PR and runs tabs', async () => {
    const { root, settle } = await render(true);
    http
      .expectOne(projectSprintUrl(TC.slug))
      .flush(sprint({ milestone: null, issues: [], byStatus: {}, planned: 0, shipped: 0, carriedOver: 0 }));
    await settle();

    expect(root.querySelector('[data-testid="no-sprint"]')).not.toBeNull();
    expect([...root.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim())).toEqual([
      'PR 1',
      'Прогоны 0',
    ]);
    expect(root.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe('PR 1');
  });

  it('on a failure shows an alert with Retry, and Retry reads again', async () => {
    const { root, settle } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).flush(
      {
        type: 'https://team-console/problems/github-unavailable',
        title: 'GitHub unavailable',
        status: 502,
      },
      { status: 502, statusText: 'Bad Gateway' },
    );
    await settle();

    const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
    expect(block.getAttribute('role')).toBe('alert');
    expect(block.getAttribute('data-failure')).toBe('unavailable');
    expect(block.textContent).toContain('Не удалось загрузить доску');

    (block.querySelector('button') as HTMLButtonElement).click();
    await settle();
    http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
    await settle();

    expect(root.querySelector('[data-testid="load-error"]')).toBeNull();
    expect(root.querySelector('h2')?.textContent).toBe('Sprint 01');
  });

  describe('on 429', () => {
    const RATE_LIMITED = {
      type: 'https://team-console/problems/github-rate-limit',
      title: 'Rate limited',
      status: 429,
    };
    const SECOND = 1000;
    // Angular and the test settle on 0 ms timers; the board's retry is the only one of a second or more.
    let setTimeoutSpy: MockInstance<typeof setTimeout>;
    let clearTimeoutSpy: MockInstance<typeof clearTimeout>;

    beforeEach(() => {
      setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    });
    afterEach(() => vi.restoreAllMocks());

    function retryTimers(): {
      readonly delay: number;
      readonly fire: () => void;
      readonly handle: unknown;
    }[] {
      return setTimeoutSpy.mock.calls.flatMap(([callback, delay], index) =>
        typeof delay === 'number' && delay >= SECOND && typeof callback === 'function'
          ? [
              {
                delay,
                fire: () => (callback as () => void)(),
                handle: setTimeoutSpy.mock.results[index]?.value,
              },
            ]
          : [],
      );
    }

    function rateLimit(retryAfter: string | null): void {
      const headers: Record<string, string> = retryAfter === null ? {} : { 'Retry-After': retryAfter };
      http
        .expectOne(projectSprintUrl(TC.slug))
        .flush(RATE_LIMITED, { status: 429, statusText: 'Too Many Requests', headers });
    }

    function pending(): number {
      return http.match(projectSprintUrl(TC.slug)).length;
    }

    /** The delay is computed from `Date.now()`, so it can be a few milliseconds short of the full wait. */
    function expectDelay(delay: number, seconds: number): void {
      expect(delay).toBeGreaterThan(seconds * SECOND - SECOND);
      expect(delay).toBeLessThanOrEqual(seconds * SECOND);
    }

    it('says when it asks again, and does so by itself after Retry-After', async () => {
      const { root, settle } = await render();
      rateLimit('42');
      await settle();

      const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
      expect(block.getAttribute('data-failure')).toBe('rate-limited');
      expect(block.textContent).toContain('GitHub просит подождать');
      expect(block.textContent).toMatch(/Доска сама попробует снова в \d{2}:\d{2}/);
      expect(pending()).toBe(0);
      const timers = retryTimers();
      expect(timers).toHaveLength(1);
      expectDelay(timers[0]?.delay ?? 0, 42);

      timers[0]?.fire();
      await settle();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();
      expect(root.querySelector('h2')?.textContent).toBe('Sprint 01');
    });

    it('two Retry-After: 0 answers give exactly one automatic retry, at the default wait, then only Retry', async () => {
      const { root, settle } = await render();
      rateLimit('0');
      await settle();

      // 0 is not a usable wait: nothing is asked at once, the one retry waits the default.
      expect(pending()).toBe(0);
      expect(retryTimers()).toHaveLength(1);
      const [first] = retryTimers();
      expect(first?.delay).toBeGreaterThanOrEqual(MIN_RETRY_SECONDS * SECOND);
      expectDelay(first?.delay ?? 0, DEFAULT_RETRY_SECONDS);

      first?.fire();
      await settle();
      rateLimit('0');
      await settle();

      expect(retryTimers()).toHaveLength(1);
      expect(pending()).toBe(0);
      const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
      expect(block.getAttribute('data-failure')).toBe('rate-limited');
      expect(block.textContent).toContain('Повторите через минуту.');
      expect(block.textContent).not.toContain('сама попробует');

      // The owner's Retry asks once more and may earn one more automatic retry.
      (block.querySelector('button') as HTMLButtonElement).click();
      await settle();
      rateLimit('10');
      await settle();
      expect(retryTimers()).toHaveLength(2);
      expectDelay(retryTimers()[1]?.delay ?? 0, 10);
    });

    it('clamps a huge Retry-After to the ceiling instead of overflowing the timer', async () => {
      const { settle } = await render();
      rateLimit('99999999999');
      await settle();

      expect(pending()).toBe(0);
      const timers = retryTimers();
      expect(timers).toHaveLength(1);
      expectDelay(timers[0]?.delay ?? 0, MAX_RETRY_SECONDS);
    });

    it('drops its retry timer when the board is destroyed', async () => {
      const { fixture, settle } = await render();
      rateLimit('42');
      await settle();
      const [timer] = retryTimers();

      fixture.destroy();

      expect(clearTimeoutSpy).toHaveBeenCalledWith(timer?.handle);
    });
  });

  it.each([
    [null, DEFAULT_RETRY_SECONDS],
    [0, DEFAULT_RETRY_SECONDS],
    [-3, DEFAULT_RETRY_SECONDS],
    [Number.NaN, DEFAULT_RETRY_SECONDS],
    [Number.POSITIVE_INFINITY, DEFAULT_RETRY_SECONDS],
    [1, MIN_RETRY_SECONDS],
    [42, 42],
    [99999999999, MAX_RETRY_SECONDS],
  ])('waits a bounded time for Retry-After %s: %s s', (retryAfter, seconds) => {
    expect(retryDelaySeconds(retryAfter)).toBe(seconds);
  });

  it.each([
    [
      'not-installed',
      404,
      { type: 'https://team-console/problems/github-app-not-installed', title: 'x', status: 404 },
      'Приложение консоли не установлено',
    ],
    ['offline', 0, null, 'Нет соединения'],
  ] as const)('tells a %s failure apart', async (failure, status, body, copy) => {
    const { root, settle } = await render();
    const request = http.expectOne(projectSprintUrl(TC.slug));
    if (status === 0) {
      request.error(new ProgressEvent('error'), { status: 0 });
    } else {
      request.flush(body, { status, statusText: 'x' });
    }
    await settle();

    const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
    expect(block.getAttribute('data-failure')).toBe(failure);
    expect(block.textContent).toContain(copy);
  });

  it('an expired Access session is unavailable, not offline: the app root shows «Сессия истекла» (#1254)', async () => {
    const { root, settle } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).flush('<html>login</html>', {
      status: 401,
      statusText: 'Unauthorized',
      headers: { 'Content-Type': 'text/html' },
    });
    await settle();

    const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
    expect(block.getAttribute('data-failure')).toBe('unavailable');
  });

  it("#366: not installed links to the project's setup page before Retry", async () => {
    const { root, settle } = await render();
    http
      .expectOne(projectSprintUrl(TC.slug))
      .flush(
        { type: 'https://team-console/problems/github-app-not-installed', title: 'x', status: 409 },
        { status: 409, statusText: 'Conflict' },
      );
    await settle();

    const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
    expect(block.textContent).toContain('Установите его на странице настройки проекта');
    expect(block.textContent).not.toContain('«Настройках»');
    const actions = [...block.querySelectorAll('a, button')];
    expect(actions.map((el) => el.textContent?.trim())).toEqual(['Открыть настройку проекта', 'Повторить']);
    expect(actions[0]?.getAttribute('href')).toBe(`/settings/projects/${TC.slug}`);
  });

  describe("the console app's new permissions not accepted (#792)", () => {
    const notAccepted = (extensions: Record<string, unknown>) => ({
      type: 'https://team-console/problems/github-permission-not-accepted',
      title: 'x',
      status: 409,
      ...extensions,
    });

    it('says what to accept where, and links to the installation settings before Retry', async () => {
      const { root, settle } = await render();
      const settingsUrl = 'https://github.com/settings/installations/7';
      http
        .expectOne(projectSprintUrl(TC.slug))
        .flush(notAccepted({ settingsUrl }), { status: 409, statusText: 'Conflict' });
      await settle();

      const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
      expect(block.getAttribute('data-failure')).toBe('permission-not-accepted');
      expect(block.textContent).toContain('Новые разрешения приложения консоли не приняты');
      expect(block.textContent).toContain('Review request → Accept new permissions');
      const link = block.querySelector<HTMLAnchorElement>('[data-testid="permission-settings-link"]');
      expect(link?.getAttribute('href')).toBe(settingsUrl);
      expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
      const actions = [...block.querySelectorAll('a, button')];
      expect(actions.at(-1)?.textContent?.trim()).toBe('Повторить');
      expect(root.querySelector('[data-testid="project-setup-link"]')).toBeNull();
    });

    it('offers no link when the settings page is missing or off github.com', async () => {
      const { root, settle } = await render();
      http
        .expectOne(projectSprintUrl(TC.slug))
        .flush(notAccepted({ settingsUrl: 'https://evil.example/settings' }), {
          status: 409,
          statusText: 'Conflict',
        });
      await settle();

      const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
      expect(block.getAttribute('data-failure')).toBe('permission-not-accepted');
      expect(block.querySelector('[data-testid="permission-settings-link"]')).toBeNull();
    });
  });

  it('offers no setup link for a failure the setup page cannot fix', async () => {
    const { root, settle } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).error(new ProgressEvent('error'), { status: 0 });
    await settle();

    expect(root.querySelector('[data-testid="load-error"] [data-testid="project-setup-link"]')).toBeNull();
  });

  it('shows nothing of a response with the wrong shape', async () => {
    const { root, settle } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).flush({ issues: '<b>x</b>' });
    await settle();

    expect(root.querySelector('[data-testid="load-error"]')?.getAttribute('data-failure')).toBe(
      'unavailable',
    );
    expect(root.querySelector('tc-lanes')).toBeNull();
    expect(handled).toEqual([]);
  });

  it('explains the tier icons once, above the lanes, with the existing tier copy', async () => {
    const { root, settle, text } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
    await settle();

    const legend = root.querySelector('[data-testid="tier-legend"]') as HTMLElement;
    expect(legend.nextElementSibling?.tagName).toBe('TC-LANES');
    expect(text('[data-testid="tier-legend"]')).toBe('Сложность: лёгкая средняя тяжёлая');
    expect([...legend.querySelectorAll('[data-tier]')].map((icon) => icon.getAttribute('data-tier'))).toEqual(
      ['light', 'standard', 'heavy'],
    );
  });

  describe('on the phone (#275)', () => {
    const cells = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLButtonElement>('.tc-lanes__cell')].map((cell) => [
        cell.textContent?.replace(/\s+/g, ' ').trim(),
        cell.getAttribute('aria-pressed'),
      ]);
    const shown = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLElement>('tc-lanes tc-lane')]
        .filter((lane) => !lane.hidden)
        .map((lane) => lane.getAttribute('data-status'));
    const tabs = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map((tab) => [
        tab.textContent?.trim(),
        tab.getAttribute('aria-selected'),
      ]);
    const visiblePanel = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLElement>('[role="tabpanel"]')].find((panel) => !panel.hidden);

    it('shows four tiles, the open count under Done, then the tabs «Задачи · PR · Прогоны»', async () => {
      const { root, settle } = await render(true);
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();

      const stats = [...root.querySelectorAll('[data-testid="stats"] div[tc-stat]')].map((stat) =>
        stat.getAttribute('data-testid'),
      );
      expect(stats).toEqual(['done-stat', 'ci-stat', 'team-stat', 'waiting-stat']);
      expect(root.querySelector('[data-testid="done-stat"] .tc-stat__sub')?.textContent).toBe(
        'ещё открыто 2',
      );
      expect(root.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('Разделы доски');
      expect(tabs(root)).toEqual([
        ['Задачи 3', 'true'],
        ['PR 1', 'false'],
        ['Прогоны 0', 'false'],
      ]);
      expect(visiblePanel(root)?.querySelector('tc-lanes')).not.toBeNull();
      expect((root.querySelector('[data-testid="pulls"]') as HTMLElement).hidden).toBe(true);
    });

    it('switches lanes with a one-row group of toggle buttons and opens on the blockers when there are any', async () => {
      const { root, settle } = await render(true);
      http
        .expectOne(projectSprintUrl(TC.slug))
        .flush(
          sprint({ issues: [issue(18), issue(14, { status: 'qa' }), issue(20, { status: 'blocked' })] }),
        );
      await settle();

      const group = root.querySelector('.tc-lanes__switch') as HTMLElement;
      expect(group.getAttribute('role')).toBe('group');
      expect(group.getAttribute('aria-label')).toBe('Задачи спринта по статусам');
      expect(cells(root)).toEqual([
        ['Одобрено, 0', 'false'],
        ['В работе, 1', 'false'],
        ['Проверка, 1', 'false'],
        ['Блокеры, 1', 'true'],
        ['Готово, 0', 'false'],
      ]);
      expect(shown(root)).toEqual(['blocked']);
    });

    it('opens on «В работе» without blockers', async () => {
      const { root, settle } = await render(true);
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();
      expect(shown(root)).toEqual(['in-progress']);
    });

    it('keeps the lane the owner picked across a refresh, and falls back when it is gone', async () => {
      const blocked = sprint({
        issues: [issue(18), issue(14, { status: 'qa' }), issue(20, { status: 'blocked' })],
      });
      const { root, fixture, settle } = await render(true);
      http.expectOne(projectSprintUrl(TC.slug)).flush(blocked);
      await settle();
      const board = fixture.debugElement.query(By.directive(SprintBoard)).componentInstance as SprintBoard;
      const pick = async (name: string) => {
        const cell = [...root.querySelectorAll<HTMLButtonElement>('.tc-lanes__cell')].find((each) =>
          each.textContent?.includes(name),
        );
        cell?.click();
        await settle();
      };
      const refresh = async (body: SprintDto) => {
        void board.reload();
        await settle();
        expect(root.querySelector('tc-lanes')).toBeNull();
        http.expectOne(projectSprintUrl(TC.slug)).flush(body);
        await settle();
      };

      await pick('Проверка');
      expect(shown(root)).toEqual(['qa']);
      await refresh(blocked);
      expect(shown(root)).toEqual(['qa']);

      await pick('Блокеры');
      expect(shown(root)).toEqual(['blocked']);
      await refresh(sprint({ issues: [issue(18)], byStatus: {} }));
      expect(shown(root)).toEqual(['in-progress']);
    });

    it('the CI tile opens the PR tab and moves focus into it', async () => {
      const { root, settle } = await render(true);
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();

      const ci = root.querySelector('[data-testid="ci-stat"] button') as HTMLButtonElement;
      expect(ci.getAttribute('aria-label')).toBe('CI: 1 PR не прошёл. Открыть PR');
      ci.click();
      await settle();

      const pulls = root.querySelector('[data-testid="pulls"]') as HTMLElement;
      expect(pulls.hidden).toBe(false);
      expect(pulls.getAttribute('role')).toBe('tabpanel');
      expect(document.activeElement).toBe(pulls);
      expect(tabs(root).map(([, selected]) => selected)).toEqual(['false', 'true', 'false']);
    });

    it('the runs tile opens the runs tab, and the board opens on it again next time', async () => {
      const { root, settle } = await render(true);
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();
      // #1042: the tile reads the GitHub run log, under «Team jobs»; the jump brings the log on screen.
      const log = root.querySelector('tc-board-run-log') as HTMLElement;
      log.scrollIntoView = vi.fn();

      (root.querySelector('[data-testid="team-stat"] button') as HTMLButtonElement).click();
      await settle();
      expect(document.activeElement).toBe(root.querySelector('[data-testid="runs"]'));
      expect(log.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });

      // The remembered tab survives a new board for the same project.
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();
      await fixture.whenStable();
      const again = fixture.nativeElement as HTMLElement;
      expect(again.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe(
        'Прогоны 0',
      );
    });

    it('opens on the tab of a deep link', async () => {
      const { root, settle } = await render(true, (host) => host.tab.set('pr'));
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();
      expect(visiblePanel(root)?.getAttribute('data-testid')).toBe('pulls');
    });
  });

  describe('on a wide screen (#275)', () => {
    it('shows five tiles and every list without tabs', async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();

      expect(root.querySelectorAll('[data-testid="stats"] div[tc-stat]')).toHaveLength(5);
      expect(root.querySelector('[role="tablist"]')).toBeNull();
      expect(root.querySelector('[data-testid="done-stat"] .tc-stat__sub')).toBeNull();
      expect((root.querySelector('[data-testid="pulls"]') as HTMLElement).hidden).toBe(false);
      expect((root.querySelector('[data-testid="runs"]') as HTMLElement).hidden).toBe(false);
    });

    it('the CI tile moves focus to the PR heading', async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();

      (root.querySelector('[data-testid="ci-stat"] button') as HTMLButtonElement).click();
      await settle();
      expect(document.activeElement).toBe(root.querySelector('[data-testid="pulls"] h2'));
      expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
    });

    it('the CI and Runs tiles scroll to their list and ring it, once at a time', async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();
      const pulls = root.querySelector('[data-testid="pulls"]') as HTMLElement;
      const runs = root.querySelector('[data-testid="runs"]') as HTMLElement;
      pulls.scrollIntoView = vi.fn();
      runs.scrollIntoView = vi.fn();

      (root.querySelector('[data-testid="ci-stat"] button') as HTMLButtonElement).click();
      await settle();
      expect(pulls.scrollIntoView).toHaveBeenCalled();
      expect(pulls.classList).toContain('tc-arrival');

      (root.querySelector('[data-testid="team-stat"] button') as HTMLButtonElement).click();
      await settle();
      expect(runs.classList).toContain('tc-arrival');
      expect(pulls.classList).not.toContain('tc-arrival');
      expect(document.activeElement).toBe(root.querySelector('[data-testid="runs"] h2.board__section-title'));
    });

    it('folds Done to its heading until Show, and Show keeps focus as «Свернуть»', async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();

      const done = root.querySelector('tc-lane[data-status="done"]') as HTMLElement;
      const toggle = done.querySelector('[data-testid="done-toggle"]') as HTMLButtonElement;
      expect(done.querySelectorAll('tc-list-row')).toHaveLength(0);
      expect(toggle.textContent?.trim()).toBe('Показать');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.getAttribute('aria-label')).toBe('Показать задачи: Готово, 1');

      toggle.focus();
      toggle.click();
      await settle();
      expect(done.querySelectorAll('tc-list-row')).toHaveLength(1);
      expect(toggle.textContent?.trim()).toBe('Свернуть');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(toggle);
    });
  });

  describe('long lists (#275)', () => {
    const many = (count: number, status: string) =>
      Array.from({ length: count }, (_, index) => issue(100 + index, { status }));

    it('shows five rows, then «Показать ещё N», which shows the rest and becomes «Свернуть»', async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint({ issues: many(7, 'in-progress') }));
      await settle();

      const lane = root.querySelector('tc-lane[data-status="in-progress"]') as HTMLElement;
      const more = lane.querySelector('[data-testid="show-more"]') as HTMLButtonElement;
      expect(lane.querySelectorAll('tc-list-row')).toHaveLength(BOARD_LIST_LIMIT);
      expect(more.textContent?.trim()).toBe('Показать ещё 2');
      expect(more.getAttribute('aria-expanded')).toBe('false');
      // The new rows come before the button.
      expect(more.previousElementSibling?.tagName).toBe('TC-SPRINT-ITEM-LIST');

      more.click();
      await settle();
      expect(lane.querySelectorAll('tc-list-row')).toHaveLength(7);
      expect(more.textContent?.trim()).toBe('Свернуть');
      expect(more.getAttribute('aria-expanded')).toBe('true');

      more.click();
      await settle();
      expect(lane.querySelectorAll('tc-list-row')).toHaveLength(BOARD_LIST_LIMIT);
    });

    it('shows no button for five rows or fewer', async () => {
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint({ issues: many(5, 'in-progress') }));
      await settle();
      expect(root.querySelector('[data-testid="show-more"]')).toBeNull();
    });

    it('lists five PRs, then «Все N PR»', async () => {
      const pulls = Array.from({ length: 6 }, (_, index) => ({
        number: 200 + index,
        title: `PR ${index}`,
        url: null,
        draft: false,
        authorTrusted: true,
        ci: 'success' as const,
      }));
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint({ openPullRequests: pulls }));
      await settle();

      const panel = root.querySelector('[data-testid="pulls"]') as HTMLElement;
      expect(panel.querySelectorAll('tc-list-row')).toHaveLength(BOARD_LIST_LIMIT);
      expect(panel.querySelector('[data-testid="show-more"]')?.textContent?.trim()).toBe('Все 6 PR');
    });

    it('cuts and counts a list in its pure helpers', () => {
      const items = [1, 2, 3, 4, 5, 6, 7];
      expect(visibleItemsOf(items)).toEqual([1, 2, 3, 4, 5]);
      expect(visibleItemsOf(items, Infinity)).toBe(items);
      expect(visibleItemsOf(items, 6)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(hiddenCountOf(items, 6)).toBe(1);
      expect(hiddenCountOf(items)).toBe(2);
      expect(hiddenCountOf([1, 2])).toBe(0);
    });
  });

  describe('«Ждут вас» (#275)', () => {
    it('says what waits for the owner and opens the project questions', async () => {
      needsYou.refreshedAt.set(1);
      needsYou.count.set(9);
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);

      const tile = root.querySelector('[data-testid="waiting-stat"]') as HTMLElement;
      const button = tile.querySelector('button') as HTMLButtonElement;
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe('9 вопросов');
      expect(button.getAttribute('aria-label')).toBe('Ждут вас: 9 вопросов. Открыть вопросы');
      button.click();
      expect(navigate).toHaveBeenCalledWith('/p/team-console/questions');
    });

    it('says «Ничего» with a check when nothing waits', async () => {
      needsYou.refreshedAt.set(1);
      const { root, settle } = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await settle();

      const tile = root.querySelector('[data-testid="waiting-stat"]') as HTMLElement;
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe('Ничего');
      expect(tile.querySelector('dt .tc-stat__icon')).not.toBeNull();
    });
  });

  it('lays the tiles out by the board width: five, four with open items under Done, or 2×2 (#294)', () => {
    expect(tileLayoutOf(null, false)).toBe('five');
    expect(tileLayoutOf(FIVE_TILES_MIN_WIDTH, false)).toBe('five');
    expect(tileLayoutOf(FIVE_TILES_MIN_WIDTH - 1, false)).toBe('four');
    expect(tileLayoutOf(FOUR_TILES_MIN_WIDTH, false)).toBe('four');
    expect(tileLayoutOf(FOUR_TILES_MIN_WIDTH - 1, false)).toBe('two');
    // A narrow screen fits its own grid (2×2, one column at large text), whatever the width.
    expect(tileLayoutOf(1200, true)).toBe('auto');
  });

  it('accepts only the board tabs as a tab', () => {
    expect(['tasks', 'pr', 'runs'].every(isBoardTab)).toBe(true);
    expect([null, 'chat', 'PR', ''].some(isBoardTab)).toBe(false);
  });

  it('reads the new project when the slug changes', async () => {
    const { fixture, settle } = await render();
    http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
    await settle();

    fixture.componentInstance.project.set({ slug: 'storify', name: 'storify' });
    await settle();

    http.expectOne(projectSprintUrl('storify')).flush(sprint());
    await settle();
  });

  describe('on the console tracker (#464): the Run log tile and the runs section read the jobs', () => {
    const CONSOLE: SprintBoardProject = { ...TC, isOnConsoleTracker: true };
    const JOBS = `${projectJobsUrl(TC.slug)}?limit=${String(JOBS_PAGE_LIMIT)}`;
    const RUNNERS = `/api/v1/accounts/${OWNER_ACCOUNT_ID}/runners`;

    /** The account read the board makes for runner names: the owner's account with one runner, or a member's. */
    async function answerRunners(role: 'owner' | 'member', runner: Partial<RunnerDto> = {}): Promise<void> {
      http
        .expectOne('/api/v1/accounts')
        .flush({ accounts: [{ id: OWNER_ACCOUNT_ID, slug: 'owner', name: 'Owner', role }] });
      if (role === 'owner') {
        await tick();
        http.expectOne(RUNNERS).flush({
          runners: [{ ...runnerFixture(), id: JOB_FIXTURE_IDS.runner, name: 'E2E Mac', ...runner }],
          pendingEnrolments: [],
          release: { version: null, minimumVersion: null },
        });
      }
    }

    async function renderConsole(phone = false) {
      const rendered = await render(phone, (host) => host.project.set(CONSOLE));
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      // #556: its sprint and tasks come from the tracker; one open sprint keeps the tiles on screen.
      http.expectOne(sprintsUrl(TC.slug)).flush({
        sprints: [
          {
            number: 1,
            title: 'Sprint 01',
            dueOn: '2026-10-16',
            state: 'open',
            description: '',
            createdAt: '2026-10-01T00:00:00Z',
            closedAt: null,
          },
        ],
      });
      await tick();
      http.expectOne((request) => request.url === itemsUrl(TC.slug)).flush({ items: [], next: null });
      return rendered;
    }

    const COST = {
      usd: 12.4,
      jobs: 7,
      missing: 0,
      running: 0,
      byFamily: { build: 12.4, check: 0 },
      pricing: 'api',
      detail: null,
    };
    /** The sprint's cost (#1562), read for the owner alone once the board is on screen. */
    const answerCost = (cost: object): void =>
      http.expectOne((request) => request.url === `/api/v1/projects/${TC.slug}/cost`).flush(cost);
    const answerNoJobs = (): void =>
      http
        .expectOne(JOBS)
        .flush({ jobs: [], nextCursor: null, runnerAvailability: 'ready', canRunNow: true });

    it('shows the owner what the sprint cost, and nothing before its first run (#1562)', async () => {
      const { root, settle } = await renderConsole();
      answerNoJobs();
      await answerRunners('owner');
      await settle();
      const request = http.expectOne((r) => r.url === `/api/v1/projects/${TC.slug}/cost`);
      expect(request.request.params.get('sprint')).toBe('1');
      expect(root.querySelector('[data-testid="sprint-cost"]')).toBeNull();
      request.flush(COST);
      await settle();
      expect(root.querySelector('[data-testid="sprint-cost"]')?.textContent).toContain('7 запусков');
    });

    it('shows no cost line for a sprint without a run', async () => {
      const { root, settle } = await renderConsole();
      answerNoJobs();
      await answerRunners('owner');
      await settle();
      answerCost({ ...COST, usd: 0, jobs: 0 });
      await settle();
      expect(root.querySelector('[data-testid="sprint-cost"]')).toBeNull();
    });

    it('never reads the sprint’s cost for a member', async () => {
      const { root, settle } = await renderConsole();
      answerNoJobs();
      await answerRunners('member');
      await settle();
      http.expectNone((request) => request.url === `/api/v1/projects/${TC.slug}/cost`);
      expect(root.querySelector('[data-testid="sprint-cost"]')).toBeNull();
    });

    it('shows the job a runner holds with the runner by name and its events; the tile says it runs', async () => {
      const { root, settle } = await renderConsole();
      http.expectOne(JOBS).flush({
        jobs: [jobFixture(), queuedJobFixture({ id: JOB_FIXTURE_IDS.second })],
        nextCursor: null,
        runnerAvailability: 'ready',
        canRunNow: true,
      });
      await answerRunners('owner');
      await settle();
      http
        .expectOne((request) => request.url === jobEventsUrl(TC.slug, JOB_FIXTURE_IDS.first))
        .flush({ events: [jobEventFixture(1, { payload: { line: 'Opened PR #512' } })], nextCursor: null });
      await settle();

      const tile = root.querySelector('[data-testid="team-stat"]') as HTMLElement;
      expect(tile.getAttribute('data-team')).toBeNull();
      expect(tile.getAttribute('data-jobs')).toBe('running');
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe('Идёт: Слот разработки');
      expect(tile.classList.contains('tc-stat--success')).toBe(true);

      const lane = root.querySelector('[data-testid="runs"]') as HTMLElement;
      const cards = [
        ...lane.querySelectorAll<HTMLElement>('[data-testid="jobs-current"] [data-testid="job-card"]'),
      ];
      expect(cards.map((card) => card.dataset['state'])).toEqual(['running', 'queued']);
      expect(cards[0]?.querySelector('[data-testid="job-runner"]')?.textContent?.trim()).toBe('E2E Mac');
      expect(cards[0]?.querySelector('[data-testid="job-event"]')?.textContent).toContain('Opened PR #512');
      expect(lane.querySelector('[data-testid="run-now"]')).not.toBeNull();
      expect(lane.querySelector('tc-sprint-run-list')).toBeNull();
      expect(lane.querySelector('.board__section-count')?.textContent?.trim()).toBe('2');
    });

    // #891: the project lives in a second owned account; its job's runner is named from that account, not the first.
    it("names the job's runner from the project's own account when that is a second owned account", async () => {
      const SECOND_ACCOUNT_ID = '01M6YSNJ0000000000000000A3';
      const { root, settle } = await render(false, (host) =>
        host.project.set({ ...CONSOLE, accountId: SECOND_ACCOUNT_ID }),
      );
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      http.expectOne(sprintsUrl(TC.slug)).flush({
        sprints: [
          {
            number: 1,
            title: 'Sprint 01',
            dueOn: '2026-10-16',
            state: 'open',
            description: '',
            createdAt: '2026-10-01T00:00:00Z',
            closedAt: null,
          },
        ],
      });
      await tick();
      http.expectOne((request) => request.url === itemsUrl(TC.slug)).flush({ items: [], next: null });
      http
        .expectOne(JOBS)
        .flush({ jobs: [jobFixture()], nextCursor: null, runnerAvailability: 'ready', canRunNow: true });
      http.expectOne('/api/v1/accounts').flush({
        accounts: [
          { id: OWNER_ACCOUNT_ID, slug: 'owner', name: 'Owner', role: 'owner' },
          { id: SECOND_ACCOUNT_ID, slug: 'two', name: 'Two', role: 'owner' },
        ],
      });
      await tick();
      const release = { version: null, minimumVersion: null };
      http.expectOne(RUNNERS).flush({ runners: [], pendingEnrolments: [], release });
      http.expectOne(`/api/v1/accounts/${SECOND_ACCOUNT_ID}/runners`).flush({
        runners: [{ ...runnerFixture(), id: JOB_FIXTURE_IDS.runner, name: 'Second Mac' }],
        pendingEnrolments: [],
        release,
      });
      await settle();
      http
        .expectOne((request) => request.url === jobEventsUrl(TC.slug, JOB_FIXTURE_IDS.first))
        .flush({ events: [], nextCursor: null });
      await settle();

      const card = root.querySelector('[data-testid="jobs-current"] [data-testid="job-card"]') as HTMLElement;
      expect(card.querySelector('[data-testid="job-runner"]')?.textContent?.trim()).toBe('Second Mac');
    });

    // #571: the only runner that serves the project hit its usage limit; the queue waits for it.
    it('says the runner is paused, why and until when, while nothing runs; a running job still reads as running', async () => {
      const until = '2026-11-11T14:30:00.000Z';
      const { root, settle } = await renderConsole();
      http.expectOne(JOBS).flush({
        jobs: [queuedJobFixture()],
        nextCursor: null,
        runnerAvailability: 'ready',
        canRunNow: true,
      });
      await answerRunners('owner', { pause: { reason: 'usage-limit', until } });
      await settle();
      const tile = root.querySelector('[data-testid="team-stat"]') as HTMLElement;
      expect(tile.getAttribute('data-jobs')).toBe('paused');
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe(
        `Лимит использования до ${localTimeOf(until, 'ru')}`,
      );
      expect(tile.classList.contains('tc-stat--danger')).toBe(false);
    });

    it('keeps a running job on the tile over a paused runner', async () => {
      const { root, settle } = await renderConsole();
      http
        .expectOne(JOBS)
        .flush({ jobs: [jobFixture()], nextCursor: null, runnerAvailability: 'ready', canRunNow: true });
      await answerRunners('owner', { pause: { reason: 'rate-limit', until: '2026-11-11T14:30:00.000Z' } });
      await settle();
      http
        .expectOne((request) => request.url === jobEventsUrl(TC.slug, JOB_FIXTURE_IDS.first))
        .flush({ events: [], nextCursor: null });
      await settle();
      expect(root.querySelector('[data-testid="team-stat"]')?.getAttribute('data-jobs')).toBe('running');
    });

    it('with no jobs yet says nothing runs in one line and offers Run now; the tile says no runs', async () => {
      const { root, settle } = await renderConsole();
      http
        .expectOne(JOBS)
        .flush({ jobs: [], nextCursor: null, runnerAvailability: 'ready', canRunNow: true });
      await answerRunners('member');
      await settle();
      expect(root.querySelector('[data-testid="team-stat"] dd')?.textContent?.trim()).toBe('Запусков нет');
      expect(root.querySelector('[data-testid="jobs-empty"]')?.textContent).toContain(
        'Сейчас ничего не выполняется',
      );
      // #1423 C6: one empty line for the whole section, not a second one for the jobs that ended.
      expect(root.querySelector('[data-testid="jobs-recent-empty"]')).toBeNull();
      expect(root.querySelector('[data-testid="jobs-lists"]')?.textContent).not.toContain('Последние задачи');
    });

    it('names an unknown runner by a short id for a member, and shows the last failure on the tile', async () => {
      const { root, settle } = await renderConsole();
      const failed = jobFixture({
        id: JOB_FIXTURE_IDS.second,
        state: 'failed',
        finishedAt: '2026-11-11T09:30:00.000Z',
        result: { summary: 'Tests failed' },
      });
      http
        .expectOne(JOBS)
        .flush({ jobs: [failed], nextCursor: null, runnerAvailability: 'ready', canRunNow: true });
      await answerRunners('member');
      await settle();
      const tile = root.querySelector('[data-testid="team-stat"]') as HTMLElement;
      expect(tile.getAttribute('data-jobs')).toBe('failed');
      expect(tile.querySelector('dd')?.textContent?.trim()).toBe('Сбой: Слот разработки');
      expect(tile.classList.contains('tc-stat--danger')).toBe(true);
      const card = root.querySelector('[data-testid="jobs-recent"] [data-testid="job-card"]') as HTMLElement;
      expect(card.querySelector('[data-testid="job-runner"]')?.textContent?.trim()).toBe(
        `…${JOB_FIXTURE_IDS.runner.slice(-6)}`,
      );
      expect(card.querySelector('[data-testid="job-summary"]')?.textContent?.trim()).toBe('Tests failed');
    });

    it('says the jobs are not available on a 403, and the tile is unknown', async () => {
      const { root, settle } = await renderConsole();
      http
        .expectOne(JOBS)
        .flush(
          { type: problemTypeOf('owner-only'), title: 'x', status: 403 },
          { status: 403, statusText: 'Forbidden', headers: { 'Content-Type': 'application/problem+json' } },
        );
      await answerRunners('member');
      await settle();
      expect(root.querySelector('[data-testid="jobs-forbidden"]')?.textContent).toContain(
        'Задачи проекта вам недоступны',
      );
      expect(root.querySelector('[data-testid="team-stat"]')?.getAttribute('data-jobs')).toBe('unknown');
      expect(root.querySelector('[data-testid="team-stat"] dd')?.textContent?.trim()).toBe('Неизвестно');
    });

    it('offers Try again after a failed read, and reads again on it', async () => {
      const { root, settle } = await renderConsole();
      http.expectOne(JOBS).flush('down', { status: 503, statusText: 'Unavailable' });
      await answerRunners('member');
      await settle();
      const block = root.querySelector('[data-testid="jobs-error"]') as HTMLElement;
      expect(block.textContent).toContain('Не удалось загрузить задачи');
      // A member gets the error block alone: nothing says they may Run now.
      expect(root.querySelector('[data-testid="run-now"]')).toBeNull();
      (block.querySelector('button') as HTMLButtonElement).click();
      http
        .expectOne(JOBS)
        .flush({ jobs: [], nextCursor: null, runnerAvailability: 'ready', canRunNow: true });
      await settle();
      expect(root.querySelector('[data-testid="jobs-empty"]')).not.toBeNull();
    });

    it('keeps Run now beside the error block for an owner after a failed first read (#848)', async () => {
      const { root, settle } = await renderConsole();
      http.expectOne(JOBS).flush('down', { status: 503, statusText: 'Unavailable' });
      await answerRunners('owner');
      await settle();
      expect(root.querySelector('[data-testid="jobs-error"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="run-now"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="jobs-availability"]')?.textContent?.trim()).toBe('');
    });

    it('shows a job Run now queued at once and reads the queue again', async () => {
      const { root, settle } = await renderConsole();
      http
        .expectOne(JOBS)
        .flush({ jobs: [], nextCursor: null, runnerAvailability: 'ready', canRunNow: true });
      await answerRunners('member');
      await settle();
      (root.querySelector('[data-testid="run-now-submit"]') as HTMLButtonElement).click();
      const post = http.expectOne(
        (request) => request.method === 'POST' && request.url === projectJobsUrl(TC.slug),
      );
      expect(post.request.body).toEqual({ kind: 'slot-pm' });
      post.flush(queuedJobFixture({ kind: 'slot-pm' }), { status: 201, statusText: 'Created' });
      await settle();
      expect(
        root
          .querySelector('[data-testid="jobs-current"] [data-testid="job-card"]')
          ?.getAttribute('data-kind'),
      ).toBe('slot-pm');
      expect(root.querySelector('[data-testid="team-stat"] dd')?.textContent?.trim()).toBe('В очереди: 1');
      http.expectOne(JOBS).flush({
        jobs: [queuedJobFixture({ kind: 'slot-pm' })],
        nextCursor: null,
        runnerAvailability: 'ready',
        canRunNow: true,
      });
      await settle();
    });
  });

  describe('on a GitHub-tracker project (#775): the team jobs above the GitHub run log', () => {
    const JOBS = `${projectJobsUrl(TC.slug)}?limit=${String(JOBS_PAGE_LIMIT)}`;
    const RUNNERS = `/api/v1/accounts/${OWNER_ACCOUNT_ID}/runners`;
    const LIST = { jobs: [], nextCursor: null };

    async function renderGitHub(
      list: Record<string, unknown>,
      runners: readonly RunnerDto[] = [],
      options: { phone?: boolean; role?: 'owner' | 'member'; team?: TeamRunDto } = {},
    ) {
      const rendered = await render(options.phone ?? false);
      http.expectOne(projectSprintUrl(TC.slug)).flush(
        sprint({
          team: options.team ?? {
            state: 'running',
            hint: null,
            runLogUrl: 'https://github.com/geeera/team-console/issues/1',
            recentRuns: [
              {
                slot: 'dev',
                slotName: 'slot-dev',
                at: '2026-11-11T09:00:00.000Z',
                state: 'finished',
              } satisfies RecentRunDto,
            ],
          },
        }),
      );
      http.expectOne(JOBS).flush({ ...LIST, ...list });
      const role = options.role ?? 'owner';
      http
        .expectOne('/api/v1/accounts')
        .flush({ accounts: [{ id: OWNER_ACCOUNT_ID, slug: 'owner', name: 'Owner', role }] });
      if (role === 'owner') {
        await tick();
        http
          .expectOne(RUNNERS)
          .flush({ runners, pendingEnrolments: [], release: { version: null, minimumVersion: null } });
      }
      await rendered.settle();
      return rendered;
    }

    const runsLane = (root: HTMLElement) => root.querySelector('[data-testid="runs"]') as HTMLElement;

    it('ready, owner: the form with its hint, then the jobs, then the GitHub run log; the tile reads the run log (Q1)', async () => {
      const { root } = await renderGitHub({ runnerAvailability: 'ready', canRunNow: true });
      const lane = runsLane(root);
      expect(lane.querySelector('[data-testid="run-now"]')).not.toBeNull();
      expect(lane.querySelector('[data-testid="jobs-availability"]')?.textContent?.trim()).toBe('');
      const select = lane.querySelector('[data-testid="run-now-kind"]') as HTMLSelectElement;
      const hint = document.getElementById(select.getAttribute('aria-describedby') ?? '');
      expect(hint?.textContent).toContain('Ревью и чат с PM запускаются со своих мест');
      const log = lane.querySelector('[data-testid="github-run-log"]') as HTMLElement;
      expect(log.querySelector('h3')?.textContent?.trim()).toBe('Журнал прогонов GitHub');
      expect(log.querySelector('tc-sprint-run-list')).not.toBeNull();
      // The jobs come first, the log after them.
      const jobs = lane.querySelector('tc-board-jobs') as HTMLElement;
      expect(jobs.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(root.querySelector('[data-testid="team-stat"]')?.getAttribute('data-team')).toBe('running');
      expect(lane.querySelector('.board__section-count')?.textContent?.trim()).toBe('1');
      // #1042: the team's Start/Stop sits under Run now, for the owner.
      const controls = lane.querySelector('[data-testid="orchestration"]') as HTMLElement;
      expect(controls).not.toBeNull();
      expect(
        (lane.querySelector('[data-testid="run-now"]') as HTMLElement).compareDocumentPosition(controls) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('ready, member: no form and no header Run, one line about the account owner', async () => {
      const { root } = await renderGitHub({ runnerAvailability: 'ready', canRunNow: false }, [], {
        role: 'member',
      });
      const lane = runsLane(root);
      expect(lane.querySelector('[data-testid="run-now"]')).toBeNull();
      expect(lane.querySelector('[data-testid="jobs-member-line"]')?.textContent?.trim()).toBe(
        'Запускать задачи может владелец аккаунта.',
      );
      expect(root.querySelector('[data-testid="board-run-now"]')).toBeNull();
      expect(lane.querySelector('[data-testid="jobs-empty"]')?.textContent).toContain(
        'Здесь появятся задачи, которые запустит владелец аккаунта.',
      );
      // #1042: a member sees neither Start nor Stop, and the board never asks for the run.
      expect(lane.querySelector('[data-testid="orchestration"]')).toBeNull();
      expect(http.match((request) => /\/orchestration$/.test(request.url))).toHaveLength(0);
      // #1036: the way to the run view, read-only, without a read of its own.
      expect(lane.querySelector('[data-testid="run-open"]')?.getAttribute('href')).toBe(
        '/p/team-console/run',
      );
    });

    it('offline, owner: an ochre line with the Runners link, Run stays enabled and says the job waits', async () => {
      const { root, settle } = await renderGitHub({ runnerAvailability: 'offline', canRunNow: true });
      const line = runsLane(root).querySelector('[data-testid="jobs-availability"]') as HTMLElement;
      expect(line.getAttribute('role')).toBe('status');
      expect(line.textContent).toContain('Раннер не в сети.');
      expect(line.textContent).toContain('Задача встанет в очередь');
      expect(line.querySelector('[data-testid="jobs-availability-runners"]')?.getAttribute('href')).toBe(
        '/settings/runners',
      );
      const submit = root.querySelector('[data-testid="run-now-submit"]') as HTMLButtonElement;
      expect(submit.disabled).toBe(false);
      expect(submit.getAttribute('aria-disabled')).not.toBe('true');
      submit.click();
      http
        .expectOne((request) => request.method === 'POST' && request.url === projectJobsUrl(TC.slug))
        .flush(queuedJobFixture({ kind: 'slot-pm' }), { status: 201, statusText: 'Created' });
      await settle();
      expect(root.querySelector('[data-testid="run-now-queued"]')?.textContent).toContain(
        'Слот PM: в очереди. Начнётся, когда раннер вернётся.',
      );
      http.expectOne(JOBS).flush({
        ...LIST,
        jobs: [queuedJobFixture({ kind: 'slot-pm' })],
        runnerAvailability: 'offline',
        canRunNow: true,
      });
      await settle();
    });

    // #810: the paused banner names the team's pause; the tile adds no line of its own, only the waiting outcome.
    it('team-paused: no availability line, Run stays enabled and says the job waits for the pause', async () => {
      const { root, settle } = await renderGitHub({ runnerAvailability: 'team-paused', canRunNow: true });
      const line = runsLane(root).querySelector('[data-testid="jobs-availability"]') as HTMLElement;
      expect(line.dataset['availability']).toBe('team-paused');
      expect(line.textContent?.trim()).toBe('');
      const submit = root.querySelector('[data-testid="run-now-submit"]') as HTMLButtonElement;
      expect(submit.disabled).toBe(false);
      submit.click();
      http
        .expectOne((request) => request.method === 'POST' && request.url === projectJobsUrl(TC.slug))
        .flush(queuedJobFixture({ kind: 'slot-pm' }), { status: 201, statusText: 'Created' });
      await settle();
      expect(root.querySelector('[data-testid="run-now-queued"]')?.textContent).toContain(
        'Слот PM: в очереди. Начнётся, когда пауза команды будет снята.',
      );
      http.expectOne(JOBS).flush({
        ...LIST,
        jobs: [queuedJobFixture({ kind: 'slot-pm' })],
        runnerAvailability: 'team-paused',
        canRunNow: true,
      });
      await settle();
    });

    // #812: an API of another version sends no availability, or one this bundle does not know. The tile reads it as
    // not known: no offline, paused or «no runner» claim, the jobs shown, Run now as the Worker allows it, a plain outcome.
    it.each<[string, Record<string, unknown>]>([
      ['no availability', { canRunNow: true }],
      [
        'an availability it does not know',
        { runnerAvailability: 'future-state', runnerUnavailableReason: 'no-runner', canRunNow: true },
      ],
    ])('unknown (%s): the jobs, no availability claim, Run now with a plain outcome', async (_name, list) => {
      const { root, settle } = await renderGitHub({ ...list, jobs: [queuedJobFixture()] });
      const lane = runsLane(root);
      const line = lane.querySelector('[data-testid="jobs-availability"]') as HTMLElement;
      expect(line.hasAttribute('data-availability')).toBe(false);
      expect(line.textContent?.trim()).toBe('');
      expect(lane.querySelector('tc-board-jobs-none')).toBeNull();
      expect(lane.querySelector('[data-testid="jobs-error"]')).toBeNull();
      expect(lane.querySelectorAll('[data-testid="jobs-current"] [data-testid="job-card"]')).toHaveLength(1);
      const submit = root.querySelector('[data-testid="run-now-submit"]') as HTMLButtonElement;
      expect(submit.disabled).toBe(false);
      submit.click();
      http
        .expectOne((request) => request.method === 'POST' && request.url === projectJobsUrl(TC.slug))
        .flush(queuedJobFixture({ kind: 'slot-pm' }), { status: 201, statusText: 'Created' });
      await settle();
      expect(root.querySelector('[data-testid="run-now-queued"]')?.textContent?.trim()).toBe(
        'Слот PM: поставлено в очередь.',
      );
      http.expectOne(JOBS).flush({ ...LIST, ...list, jobs: [queuedJobFixture({ kind: 'slot-pm' })] });
      await settle();
    });

    it('offline, member: the member wording, with no Runners link', async () => {
      const { root } = await renderGitHub({ runnerAvailability: 'offline', canRunNow: false }, [], {
        role: 'member',
      });
      const line = runsLane(root).querySelector('[data-testid="jobs-availability"]') as HTMLElement;
      expect(line.textContent).toContain('Задачи начнутся, когда он снова подключится.');
      expect(line.querySelector('a')).toBeNull();
    });

    it('paused: the owner hears until when; a member hears no time', async () => {
      const until = '2026-11-11T18:40:00.000Z';
      const paused = runnerFixture({ allowedProjects: [TC.slug], pause: { reason: 'usage-limit', until } });
      const owner = await renderGitHub({ runnerAvailability: 'paused', canRunNow: true }, [paused]);
      expect(runsLane(owner.root).querySelector('[data-testid="jobs-availability"]')?.textContent).toContain(
        `Раннер на паузе до ${localTimeOf(until, 'ru')} — лимит использования.`,
      );
      document.body.innerHTML = '';
      http.match(() => true);
      TestBed.resetTestingModule();
      const member = await renderGitHub({ runnerAvailability: 'paused', canRunNow: false }, [], {
        role: 'member',
      });
      const text =
        runsLane(member.root).querySelector('[data-testid="jobs-availability"]')?.textContent ?? '';
      expect(text).toContain('Раннер на паузе.');
      expect(text).not.toContain(localTimeOf(until, 'ru'));
    });

    it('none, owner: a block instead of the form, naming the project, with the Runners link and no Run button', async () => {
      const { root, settle } = await renderGitHub({
        runnerAvailability: 'none',
        canRunNow: true,
        runnerUnavailableReason: 'no-runner',
      });
      const lane = runsLane(root);
      const none = lane.querySelector('[data-testid="jobs-none"]') as HTMLElement;
      expect(none.dataset['none']).toBe('owner');
      expect(none.querySelector('h4')?.textContent?.trim()).toBe('Нет раннера для этого проекта');
      expect(none.querySelector('[data-testid="jobs-none-body"]')?.textContent).toContain('Team Console');
      expect(none.querySelector('[data-testid="jobs-none-runners"]')?.getAttribute('href')).toBe(
        '/settings/runners',
      );
      expect(lane.querySelector('[data-testid="run-now"]')).toBeNull();
      expect(lane.querySelector('[data-testid="run-now-submit"]')).toBeNull();
      // #1042: Start stays, held back with its visible reason.
      http.expectOne(`/api/v1/projects/${TC.slug}/orchestration`).flush({
        runId: null,
        steps: 0,
        state: 'idle',
        liveStepId: null,
        children: { queued: 0, running: 0, finished: 0, failed: 0 },
      });
      await settle();
      const start = lane.querySelector('[data-testid="orchestration-action"]') as HTMLButtonElement;
      expect(start.getAttribute('aria-disabled')).toBe('true');
      const reason = document.getElementById(start.getAttribute('aria-describedby') ?? '');
      expect(reason?.textContent).toContain('ни один раннер не обслуживает этот проект');
    });

    it('none, member: the generic copy without a name and no action', async () => {
      const { root } = await renderGitHub({ runnerAvailability: 'none', canRunNow: false }, [], {
        role: 'member',
      });
      const none = runsLane(root).querySelector('[data-testid="jobs-none"]') as HTMLElement;
      expect(none.dataset['none']).toBe('member');
      expect(none.textContent).toContain('Подключить раннер может владелец аккаунта.');
      expect(none.querySelector('a')).toBeNull();
      expect(none.querySelector('details')).toBeNull();
    });

    const d3Runner = (overrides: Partial<RunnerDto> = {}): RunnerDto =>
      runnerFixture({
        name: 'Mac',
        projectScope: 'all',
        allowedProjects: [],
        capabilities: { local: true, maxConcurrency: 1, accessSources: ['subscription'] },
        servedProjects: [{ slug: 'storify', accessSource: 'subscription', fit: true }],
        ...overrides,
      });

    it('none, D3: another owner’s subscription runner, named in isolation, with Connect and Why', async () => {
      const { root } = await renderGitHub(
        { runnerAvailability: 'none', canRunNow: true, runnerUnavailableReason: 'other-owner-subscription' },
        [d3Runner()],
      );
      const none = runsLane(root).querySelector('[data-testid="jobs-none"]') as HTMLElement;
      expect(none.dataset['none']).toBe('d3');
      expect(none.querySelector('h4')?.textContent?.trim()).toBe('Этот раннер не обслуживает ваши проекты');
      expect(none.querySelector('[data-testid="jobs-none-body"]')?.textContent).toContain(
        'Раннер «\u2068Mac\u2069» работает по подписке Claude другого владельца аккаунта.',
      );
      expect(none.querySelector('[data-testid="jobs-none-connect"]')?.getAttribute('href')).toBe(
        '/settings/runners',
      );
      expect(none.querySelector('details summary')?.textContent?.trim()).toBe('Почему так');
    });

    it('none, D3: the viewer’s own runner gets its own copy and the link to the runner', async () => {
      const { root } = await renderGitHub(
        { runnerAvailability: 'none', canRunNow: true, runnerUnavailableReason: 'other-owner-subscription' },
        [d3Runner({ name: 'Mac\u202E', enrolledByYou: true })],
      );
      const none = runsLane(root).querySelector('[data-testid="jobs-none"]') as HTMLElement;
      expect(none.dataset['none']).toBe('d3-mine');
      expect(none.querySelector('h4')?.textContent?.trim()).toBe('Ваш раннер не обслуживает этот проект');
      // A bidi override in the name is dropped; the name stays isolated.
      expect(none.textContent).not.toContain('\u202E');
      expect(none.querySelector('[data-testid="jobs-none-runner"]')?.textContent?.trim()).toBe(
        'Открыть раннер «\u2068Mac\u2069»',
      );
    });

    it('none, D3 reason without a matching runner in the owner’s list: the generic owner copy', async () => {
      const { root } = await renderGitHub({
        runnerAvailability: 'none',
        canRunNow: true,
        runnerUnavailableReason: 'other-owner-subscription',
      });
      expect((runsLane(root).querySelector('[data-testid="jobs-none"]') as HTMLElement).dataset['none']).toBe(
        'owner',
      );
    });

    // #775 (migration 0038): the owners' display names, when the Worker sends any; isolated, never markup.
    it('names the account owners to a member, on the line and in the «no runner» block', async () => {
      const ready = await renderGitHub(
        { runnerAvailability: 'ready', canRunNow: false, accountOwnerNames: ['Анна', 'Борис'] },
        [],
        { role: 'member' },
      );
      expect(
        runsLane(ready.root).querySelector('[data-testid="jobs-member-line"]')?.textContent?.trim(),
      ).toBe('Запускать задачи может владелец аккаунта — \u2068Анна\u2069, \u2068Борис\u2069.');
      document.body.innerHTML = '';
      http.match(() => true);
      TestBed.resetTestingModule();
      const none = await renderGitHub(
        { runnerAvailability: 'none', canRunNow: false, accountOwnerNames: ['Анна'] },
        [],
        { role: 'member' },
      );
      expect(runsLane(none.root).querySelector('[data-testid="jobs-none-body"]')?.textContent?.trim()).toBe(
        'Ни один раннер аккаунта пока не обслуживает этот проект. Подключить раннер может владелец аккаунта — \u2068Анна\u2069.',
      );
    });

    it('names the runner’s owner in D3 and the project’s creator in the own-runner D3', async () => {
      const other = await renderGitHub(
        { runnerAvailability: 'none', canRunNow: true, runnerUnavailableReason: 'other-owner-subscription' },
        [d3Runner({ enrolledByName: 'Анна' })],
      );
      expect(runsLane(other.root).querySelector('[data-testid="jobs-none-body"]')?.textContent).toContain(
        'Раннер «\u2068Mac\u2069» работает по подписке Claude, владелец подписки — \u2068Анна\u2069.',
      );
      document.body.innerHTML = '';
      http.match(() => true);
      TestBed.resetTestingModule();
      const mine = await renderGitHub(
        {
          runnerAvailability: 'none',
          canRunNow: true,
          runnerUnavailableReason: 'other-owner-subscription',
          projectCreatorName: 'Борис\u202E',
        },
        [d3Runner({ enrolledByYou: true })],
      );
      const body = runsLane(mine.root).querySelector('[data-testid="jobs-none-body"]')?.textContent ?? '';
      expect(body).toContain('создал другой владелец — \u2068Борис\u2069.');
      expect(body).not.toContain('\u202E');
    });

    it('a refused kind says so in clay and queues nothing', async () => {
      const { root, settle } = await renderGitHub({ runnerAvailability: 'ready', canRunNow: true });
      (root.querySelector('[data-testid="run-now-submit"]') as HTMLButtonElement).click();
      http
        .expectOne((request) => request.method === 'POST' && request.url === projectJobsUrl(TC.slug))
        .flush(
          { type: problemTypeOf('tracker-not-cut-over'), title: 'x', status: 409 },
          { status: 409, statusText: 'Conflict', headers: { 'Content-Type': 'application/problem+json' } },
        );
      await settle();
      expect(root.querySelector('[data-testid="run-now-error"]')?.textContent).toContain(
        'Задачу этого вида отсюда не запустить',
      );
      expect(root.querySelector('[data-testid="jobs-current"]')).toBeNull();
    });

    it('loading: no form until availability is known', async () => {
      const rendered = await render();
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      await rendered.settle();
      const lane = runsLane(rendered.root);
      expect(lane.querySelector('[data-testid="jobs-loading"]')).not.toBeNull();
      expect(lane.querySelector('[data-testid="run-now"]')).toBeNull();
      expect(lane.querySelector('[data-testid="jobs-none"]')).toBeNull();
    });

    it('the header Run on the phone opens the runs tab and lands on «What to run»', async () => {
      const { root, settle } = await renderGitHub({ runnerAvailability: 'ready', canRunNow: true }, [], {
        phone: true,
      });
      (root.querySelector('[data-testid="board-run-now"]') as HTMLButtonElement).click();
      await settle();
      expect(runsLane(root).hidden).toBe(false);
      expect(document.activeElement).toBe(root.querySelector('[data-testid="run-now-kind"]'));
    });

    it('the header Run lands on the «no runner» heading when there is no form', async () => {
      const { root, settle } = await renderGitHub({
        runnerAvailability: 'none',
        canRunNow: true,
        runnerUnavailableReason: 'no-runner',
      });
      (root.querySelector('[data-testid="board-run-now"]') as HTMLButtonElement).click();
      await settle();
      expect(document.activeElement).toBe(root.querySelector('[data-testid="jobs-none"] h4'));
    });
  });

  describe('on the console tracker (#556): the current sprint and its tasks come from the tracker', () => {
    const CONSOLE: SprintBoardProject = { ...TC, isOnConsoleTracker: true };
    const JOBS = `${projectJobsUrl(TC.slug)}?limit=${String(JOBS_PAGE_LIMIT)}`;

    function trackerSprint(
      number: number,
      dueOn: string | null,
      state: 'open' | 'closed' = 'open',
    ): TrackerSprintDto {
      const title = `Sprint ${String(number).padStart(2, '0')}`;
      return {
        number,
        title,
        dueOn,
        state,
        description: '',
        createdAt: '2026-11-01T00:00:00Z',
        closedAt: null,
        openCount: 0,
      };
    }

    const tracked = (number: number, overrides: Partial<ItemSummaryDto> = {}): ItemSummaryDto =>
      itemFixture({
        key: `TC-${String(number)}`,
        number,
        title: `Task ${String(number)}`,
        sprint: 4,
        ...overrides,
      });

    /** Answers everything but the tracker reads: GitHub's `/sprint` (pull requests), the jobs and the accounts. */
    async function renderTracker() {
      const rendered = await render(false, (host) => host.project.set(CONSOLE));
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      http
        .expectOne(JOBS)
        .flush({ jobs: [], nextCursor: null, runnerAvailability: 'ready', canRunNow: true });
      http
        .expectOne('/api/v1/accounts')
        .flush({ accounts: [{ id: OWNER_ACCOUNT_ID, slug: 'o', name: 'O', role: 'member' }] });
      return rendered;
    }

    it('shows the earliest open tracker sprint with its tasks by lane, not the GitHub milestone', async () => {
      const { root, settle, lanes, text } = await renderTracker();
      http.expectOne(sprintsUrl(TC.slug)).flush({
        // Demo dates stay in the past so the label never turns into «Сегодня демо» / «через N дней».
        sprints: [
          trackerSprint(3, '2026-10-02', 'closed'),
          trackerSprint(5, '2026-10-30'),
          trackerSprint(4, '2026-10-16'),
        ],
      });
      await settle();
      const read = http.expectOne((request) => request.url === itemsUrl(TC.slug));
      expect(read.request.params.get('sprint')).toBe('4');
      expect(read.request.params.get('state')).toBe('all');
      read.flush({
        items: [
          tracked(11, { status: 'in-progress', kind: 'feature' }),
          tracked(12, { status: 'blocked', kind: 'bug' }),
          tracked(13, { status: 'done', kind: 'chore', state: 'closed' }),
        ],
        next: null,
      });
      await settle();

      expect(text('h2')).toBe('Sprint 04');
      expect(text('[data-testid="demo"]')).toMatch(/^Демо 16 октября/);
      expect(lanes()).toEqual({ approved: 0, 'in-progress': 1, qa: 0, blocked: 1, done: 1 });
      expect(root.querySelector('[data-testid="done-stat"] dd')?.textContent?.trim()).toBe('1 из 3');
      // Rows open the console task (#557), not GitHub; the pull requests come from GitHub and open their console
      // page with the gate and verdicts (#1106), which links on to GitHub.
      expect(root.querySelector('tc-lane [data-number="11"] a')?.getAttribute('href')).toBe(
        '/p/team-console/t/11',
      );
      expect(root.querySelector('tc-lane [data-number="12"] [data-testid="kind"]')?.textContent).toBe(
        'Ошибка',
      );
      expect(text('[data-testid="open-count"]')).toBe('2 открытые');
      expect(root.querySelector('[data-testid="pulls"] a')?.getAttribute('href')).toBe(
        '/p/team-console/prs/45',
      );
    });

    it('#1423 S6: a task moved from the risen backlog into the empty sprint keeps the same backlog under the lanes', async () => {
      const { root, settle, lanes } = await render(false, (host) => {
        host.project.set(CONSOLE);
        host.withBacklog.set(true);
      });
      http.expectOne(projectSprintUrl(TC.slug)).flush(sprint());
      http
        .expectOne(JOBS)
        .flush({ jobs: [], nextCursor: null, runnerAvailability: 'ready', canRunNow: true });
      http
        .expectOne('/api/v1/accounts')
        .flush({ accounts: [{ id: OWNER_ACCOUNT_ID, slug: 'o', name: 'O', role: 'member' }] });
      http.expectOne(sprintsUrl(TC.slug)).flush({ sprints: [trackerSprint(4, '2026-10-16')] });
      await settle();
      http.expectOne((request) => request.url === itemsUrl(TC.slug)).flush({ items: [], next: null });
      await settle();
      const backlog = root.querySelector('[data-testid="backlog-stub"]');
      expect(root.querySelector('.board__tasks')?.contains(backlog)).toBe(true);

      TestBed.inject(BoardMoves).handlers.moved({
        item: itemFixture({ key: 'TC-21', number: 21, title: 'Task 21', sprint: 4, status: 'approved' }),
        from: null,
        to: 4,
        isUndo: false,
      });
      await settle();

      expect(lanes()['approved']).toBe(1);
      expect(root.querySelector('[data-testid="empty-sprint"]')).toBeNull();
      // The very same node: the folders were not destroyed, so their rows and the focus in them stay.
      expect(root.querySelector('[data-testid="backlog-stub"]')).toBe(backlog);
      expect(root.querySelector('.board__tasks')?.contains(backlog)).toBe(true);
      const tabs = root.querySelector('tc-tabs') as HTMLElement;
      expect(tabs.nextElementSibling?.matches('[data-testid="backlog-stub"]') ?? false).toBe(false);
    });

    it('says there is no current sprint when the tracker has no open one, and reads no items', async () => {
      const { root, settle } = await renderTracker();
      http.expectOne(sprintsUrl(TC.slug)).flush({ sprints: [trackerSprint(3, '2026-11-13', 'closed')] });
      await settle();
      http.expectNone((request) => request.url === itemsUrl(TC.slug));
      expect(root.querySelector('[data-testid="no-sprint"]')).not.toBeNull();
    });

    it('keeps the team-stat jobs tile when the tracker has no sprint yet', async () => {
      const { root, settle } = await renderTracker();
      http.expectOne(sprintsUrl(TC.slug)).flush({ sprints: [] });
      await settle();
      expect(root.querySelector('[data-testid="team-stat"]')?.getAttribute('data-jobs')).toBe('none');
      expect(root.querySelector('[data-testid="no-sprint"]')).not.toBeNull();
      expect(root.querySelector('h2.board__title')).toBeNull();
    });

    it.each([
      ['offline', 'offline', { status: 0, statusText: 'Unknown Error' }],
      ['unavailable', 'a 5xx', { status: 503, statusText: 'Unavailable' }],
      ['unavailable', 'a 403', { status: 403, statusText: 'Forbidden' }],
    ] as const)('shows the %s failure for %s from the tracker, with Retry', async (failure, _case, error) => {
      const { root, settle } = await renderTracker();
      const sprints = http.expectOne(sprintsUrl(TC.slug));
      if (error.status === 0) {
        sprints.error(new ProgressEvent('error'), error);
      } else {
        sprints.flush({ type: problemTypeOf('owner-only'), title: 'x', status: error.status }, error);
      }
      await settle();
      const block = root.querySelector('[data-testid="load-error"]') as HTMLElement;
      expect(block.getAttribute('data-failure')).toBe(failure);
      expect(block.querySelector('button')).not.toBeNull();
    });
  });
});
