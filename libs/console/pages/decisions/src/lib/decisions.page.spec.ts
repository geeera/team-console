import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  type TestRequest,
} from '@angular/common/http/testing';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { DECISIONS_URL, decisionEntryFixture } from '@console/entities/decision-log';
import { ACCOUNTS_URL } from '@console/entities/runner';
import { provideConsoleI18n } from '@console/shared/i18n';
import { openSelect, pickSelectOption, selectLabelOf, selectOptionsOf } from '@console/shared/ui/testing';
import {
  ASK_CATEGORIES,
  type AccountMembershipDto,
  type DecisionLogEpicsDto,
  type DecisionLogListDto,
  type ProjectDto,
} from '@shared/contracts';
import { DecisionsPage } from './decisions.page';

/** `pending`: `GET /accounts` never answers, so the screen does not know whose log it is. */
type Role = 'owner' | 'member' | 'pending';
type DecisionsAnswer = DecisionLogListDto | ((request: TestRequest) => void);

const EMPTY: DecisionLogListDto = { decisions: [], next: null, prev: null, total: 0 };
const ONE: DecisionLogListDto = { decisions: [decisionEntryFixture()], next: null, prev: null, total: 1 };
const ACCOUNT_ID = '01J0000000000000000000ACCT';
const OTHER_ACCOUNT_ID = '01J0000000000000000000ACC2';
const NO_EPICS: DecisionLogEpicsDto = { projects: [], truncated: false };

function project(slug: string, displayName: string, overrides: Partial<ProjectDto> = {}): ProjectDto {
  return {
    slug,
    repo: `acme/${slug}`,
    displayName,
    routineId: null,
    addedAt: '2026-11-01T10:00:00.000Z',
    archivedAt: null,
    accountId: ACCOUNT_ID,
    ...overrides,
  } as ProjectDto;
}

describe('DecisionsPage (#1327 S3, #1445)', () => {
  let fixture: ComponentFixture<DecisionsPage>;
  let http: HttpTestingController;
  let role: Role;
  /** Answers for `GET /decisions`, in order; the last one repeats. */
  let answers: DecisionsAnswer[];
  let decisionCalls: URLSearchParams[];
  let epics: DecisionLogEpicsDto;
  /** `GET /decisions/epics?project=`, by project. */
  let projectEpics: Record<string, DecisionLogEpicsDto>;
  let projects: ProjectDto[];
  /** Replaces the one account of `role`. */
  let accounts: AccountMembershipDto[] | null;
  let accountsFail: boolean;

  beforeEach(() => {
    epics = NO_EPICS;
    projectEpics = {};
    projects = [];
    accounts = null;
    accountsFail = false;
  });

  function answerPending(): void {
    for (const request of http.match((req) => req.url === ACCOUNTS_URL)) {
      if (accountsFail) {
        request.flush({}, { status: 503, statusText: 'Service Unavailable' });
      } else if (role !== 'pending') {
        request.flush({ accounts: accounts ?? [{ id: ACCOUNT_ID, slug: 'acme', name: 'Acme', role }] });
      }
    }
    for (const request of http.match((req) => req.url.startsWith(`${ACCOUNTS_URL}/`))) {
      request.flush({ runners: [], pendingEnrolments: [], release: { version: null, minimumVersion: null } });
    }
    for (const request of http.match((req) => req.url.startsWith('/api/v1/projects'))) {
      const all = request.request.params.get('include') === 'archived';
      request.flush(projects.filter((row) => all || row.archivedAt === null));
    }
    for (const request of http.match((req) => req.url === `${DECISIONS_URL}/epics`)) {
      const slug = request.request.params.get('project');
      request.flush(slug === null ? epics : (projectEpics[slug] ?? NO_EPICS));
    }
    for (const request of http.match((req) => req.url === DECISIONS_URL)) {
      decisionCalls.push(new URLSearchParams(request.request.params.toString()));
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (typeof answer === 'function') {
        answer(request);
      } else {
        request.flush(answer ?? EMPTY);
      }
    }
  }

  async function settle(): Promise<HTMLElement> {
    for (let round = 0; round < 4; round += 1) {
      answerPending();
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
      fixture.detectChanges();
    }
    return fixture.nativeElement as HTMLElement;
  }

  async function render(as: Role, decisions: DecisionsAnswer[], url = '/'): Promise<HTMLElement> {
    role = as;
    answers = decisions;
    decisionCalls = [];
    await TestBed.configureTestingModule({
      imports: [DecisionsPage],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), provideConsoleI18n()],
    }).compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    await TestBed.inject(Router).navigateByUrl(url);
    fixture = TestBed.createComponent(DecisionsPage);
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    return settle();
  }

  const testid = (root: HTMLElement, id: string) => root.querySelector(`[data-testid="${id}"]`);
  const kindValues = async (root: HTMLElement) =>
    (await selectOptionsOf(testid(root, 'decisions-filter-kind') as HTMLElement)).map(
      (option) => option.value,
    );

  it('is titled Decisions and lists the entries with the owner copy', async () => {
    const root = await render('owner', [ONE]);
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Решения');
    expect(root.textContent).toContain('Всё, что вы решили');
    expect(root.querySelectorAll('[data-testid="decision-entry"]')).toHaveLength(1);
    expect(root.textContent).toContain('Ваши слова');
  });

  it('offers the owner every kind and «Без вида», which reads kind=none', async () => {
    const root = await render('owner', [EMPTY]);
    expect(await kindValues(root)).toEqual(['', 'none', ...ASK_CATEGORIES]);
    await TestBed.inject(Router).navigateByUrl('/?kind=none');
    await settle();
    expect(decisionCalls.at(-1)?.get('kind')).toBe('none');
  });

  it('tells a member that nothing of their projects is decided yet, with no owner kinds to filter on', async () => {
    const root = await render('member', [EMPTY]);
    expect(testid(root, 'decisions-empty')?.textContent).toContain('По вашим проектам решений пока нет');
    expect(await kindValues(root)).toEqual(['', 'scope', 'design']);
  });

  it('shows neither the owner nor the member copy until the role is known', async () => {
    const root = await render('pending', [ONE]);
    expect(root.textContent).not.toContain('Всё, что вы решили');
    expect(root.textContent).not.toContain('Решения владельца по вашим проектам');
    expect(root.textContent).not.toContain('Ваши слова');
    expect(root.textContent).not.toContain('Слова владельца');
    expect(await kindValues(root)).toEqual(['', 'scope', 'design']);
  });

  it('opens at a focused older entry and prepends the newer pages, keeping them on a return to the tab', async () => {
    const prev = '2026-12-09T11:32:00.000Z/20';
    const focused: DecisionLogListDto = {
      decisions: [decisionEntryFixture({ id: 20 })],
      next: null,
      prev,
      total: 3,
    };
    const root = await render(
      'owner',
      [
        focused,
        {
          decisions: [decisionEntryFixture({ id: 22 }), decisionEntryFixture({ id: 21 })],
          next: null,
          prev: null,
          total: 3,
        },
        focused,
      ],
      '/?focus=20',
    );
    expect(decisionCalls[0]?.get('focus')).toBe('20');
    (testid(root, 'decisions-newer') as HTMLButtonElement).click();
    await settle();
    expect(decisionCalls[1]?.get('before')).toBe(prev);
    const ids = [...root.querySelectorAll('[data-decision-id]')].map((row) =>
      row.getAttribute('data-decision-id'),
    );
    expect(ids).toEqual(['22', '21', '20']);
    expect(testid(root, 'decisions-newer')).toBeNull();

    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(decisionCalls.at(-1)?.get('focus')).toBe('20');
    expect(decisionCalls.some((params) => params.toString() === '')).toBe(false);
    expect(
      [...root.querySelectorAll('[data-decision-id]')].map((row) => row.getAttribute('data-decision-id')),
    ).toEqual(['22', '21', '20']);
    expect(testid(root, 'decisions-newer')).toBeNull();
  });

  describe('focus after «Показать новее» (#1478)', () => {
    const page = (ids: number[], prev: string | null): DecisionLogListDto => ({
      decisions: ids.map((id) => decisionEntryFixture({ id })),
      next: null,
      prev,
      total: 3,
    });
    const PREV = '2026-12-09T11:32:00.000Z/20';
    const focusedId = () =>
      document.activeElement?.closest('[data-decision-id]')?.getAttribute('data-decision-id');

    async function pressNewer(root: HTMLElement): Promise<void> {
      // Focus is only real on an element in the document.
      document.body.append(root);
      const newer = testid(root, 'decisions-newer') as HTMLButtonElement;
      newer.focus();
      expect(document.activeElement).toBe(newer);
      newer.click();
      await settle();
    }

    it('moves to the first new entry', async () => {
      const root = await render('owner', [page([20], PREV), page([22, 21], null)], '/?focus=20');
      await pressNewer(root);
      expect(focusedId()).toBe('22');
      expect(document.activeElement?.tagName).toBe('H3');
    });

    it('moves to the first entry when the page held repeats only and the button is gone', async () => {
      const root = await render('owner', [page([20], PREV), page([20], null)], '/?focus=20');
      await pressNewer(root);
      expect(testid(root, 'decisions-newer')).toBeNull();
      expect(focusedId()).toBe('20');
    });

    it('stays on the button while there is more above a page of repeats', async () => {
      const root = await render('owner', [page([20], PREV), page([20], PREV)], '/?focus=20');
      await pressNewer(root);
      expect(document.activeElement).toBe(testid(root, 'decisions-newer'));
    });
  });

  it('words each entry by the reader’s role in its own account (#1478)', async () => {
    accounts = [
      { id: ACCOUNT_ID, slug: 'acme', name: 'Acme', role: 'owner' },
      { id: OTHER_ACCOUNT_ID, slug: 'beta', name: 'Beta', role: 'member' },
    ];
    projects = [project('mine', 'Mine'), project('theirs', 'Theirs', { accountId: OTHER_ACCOUNT_ID })];
    const entryOf = (id: number, slug: string) =>
      decisionEntryFixture({ id, project: { slug, displayName: slug }, kind: null, categories: [] });
    const root = await render('owner', [
      { decisions: [entryOf(2, 'mine'), entryOf(1, 'theirs')], next: null, prev: null, total: 2 },
    ]);
    const mine = root.querySelector('[data-decision-id="2"]')?.textContent;
    const theirs = root.querySelector('[data-decision-id="1"]')?.textContent;
    expect(mine).toContain('Ваши слова');
    expect(mine).toContain('без вида');
    expect(theirs).toContain('Слова владельца');
    expect(theirs).not.toContain('Ваши слова');
    expect(theirs).not.toContain('без вида');
  });

  it('asks whose log it is again on a return to the tab after a failed read (#1478)', async () => {
    accountsFail = true;
    const root = await render('owner', [ONE]);
    expect(root.textContent).not.toContain('Ваши слова');
    accountsFail = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(root.textContent).toContain('Всё, что вы решили');
    expect(root.textContent).toContain('Ваши слова');
    expect(await kindValues(root)).toEqual(['', 'none', ...ASK_CATEGORIES]);
  });

  it('names an archived project in both filters and shows it once picked (#1481)', async () => {
    projects = [
      project('acme', 'Acme'),
      project('old', 'Старый проект', { archivedAt: '2026-12-01T10:00:00.000Z' }),
    ];
    epics = {
      projects: [{ project: 'old', epics: [{ number: 40, key: null, title: 'Хранилище' }] }],
      truncated: false,
    };
    const root = await render('owner', [EMPTY, ONE]);
    const epicPicker = testid(root, 'decisions-filter-epic') as HTMLElement;
    const projectPicker = testid(root, 'decisions-filter-project') as HTMLElement;
    expect((await selectOptionsOf(projectPicker)).map((option) => option.label)).toEqual([
      'Все проекты',
      'Acme',
      'Старый проект',
    ]);
    const headings = async (trigger: HTMLElement) => {
      const listbox = await openSelect(trigger);
      const labels = [...listbox.querySelectorAll('.tc-select-panel__group')].map((row) => row.textContent);
      trigger.click();
      return labels;
    };
    expect(await headings(projectPicker)).toEqual(['В архиве']);
    expect(await headings(epicPicker)).toEqual(['Старый проект']);
    await pickSelectOption(epicPicker, 'old/40');
    await settle();
    expect(decisionCalls.at(-1)?.get('project')).toBe('old');
    expect(selectLabelOf(projectPicker)).toBe('Старый проект');
  });

  it('says the epic list is cut, and reads a chosen project’s own list whole (#1482)', async () => {
    projects = [project('acme', 'Acme'), project('zeta', 'Zeta')];
    epics = {
      projects: [{ project: 'acme', epics: [{ number: 1, key: null, title: null }] }],
      truncated: true,
    };
    projectEpics = {
      zeta: {
        projects: [{ project: 'zeta', epics: [{ number: 9, key: null, title: 'Отчёты' }] }],
        truncated: false,
      },
    };
    const root = await render('owner', [EMPTY]);
    const picker = testid(root, 'decisions-filter-epic') as HTMLElement;
    const hintOf = async () => {
      const listbox = await openSelect(picker);
      const hint = listbox.querySelector('.tc-select-panel__hint')?.textContent ?? null;
      picker.click();
      return hint;
    };
    expect(await hintOf()).toBe('Список неполный. Выберите проект, чтобы увидеть все его эпики.');
    await pickSelectOption(testid(root, 'decisions-filter-project') as HTMLElement, 'zeta');
    await settle();
    expect((await selectOptionsOf(picker)).map((option) => option.label)).toEqual([
      'Все эпики',
      'Без эпика',
      '#9 Отчёты',
    ]);
    expect(await hintOf()).toBeNull();
  });

  it('offers every project’s epics with their key and title, and a grouped pick narrows the project too', async () => {
    epics = {
      projects: [
        { project: 'acme', epics: [{ number: 40, key: 'TC-40', title: 'Хранилище' }] },
        { project: 'beta', epics: [{ number: 7, key: null, title: null }] },
      ],
      truncated: false,
    };
    const root = await render('owner', [ONE]);
    const picker = testid(root, 'decisions-filter-epic') as HTMLElement;
    expect((await selectOptionsOf(picker)).map((option) => [option.value, option.label])).toEqual([
      ['', 'Все эпики'],
      ['none', 'Без эпика'],
      ['acme/40', 'TC-40 Хранилище'],
      ['beta/7', '#7'],
      // The loaded entry's own epic, named by the entry until the facets know it.
      ['tc/1300', '#1300'],
    ]);
    await pickSelectOption(picker, 'acme/40');
    await settle();
    expect(decisionCalls.at(-1)?.get('project')).toBe('acme');
    expect(decisionCalls.at(-1)?.get('epic')).toBe('40');
    expect((await selectOptionsOf(picker)).map((option) => option.value)).toEqual(['', 'none', '40']);
  });

  it('says a search over the cap is too long, with no retry that could never succeed', async () => {
    const tooLong = (request: TestRequest) =>
      request.flush(
        { type: 'https://team-console/problems/query-invalid', title: 'x', status: 422, field: 'q' },
        { status: 422, statusText: 'Unprocessable Entity' },
      );
    const root = await render('owner', [ONE, tooLong]);
    await TestBed.inject(Router).navigateByUrl(`/?q=${'я'.repeat(201)}`);
    await settle();
    expect(testid(root, 'decisions-search-too-long')?.textContent).toContain('Запрос слишком длинный');
    expect(testid(root, 'decisions-search-failed')?.querySelector('button')).toBeNull();
    expect(root.querySelectorAll('[data-testid="decision-entry"]')).toHaveLength(1);
  });

  it('says a failed filter read failed to apply the filter, not that the search failed', async () => {
    const failing = (request: TestRequest) =>
      request.flush({}, { status: 503, statusText: 'Service Unavailable' });
    const root = await render('owner', [ONE, failing]);
    await TestBed.inject(Router).navigateByUrl('/?kind=money');
    await settle();
    const failed = testid(root, 'decisions-search-failed');
    expect(failed?.textContent).toContain('Не удалось применить фильтр.');
    expect(failed?.textContent).not.toContain('Поиск не удался');
    expect(failed?.querySelector('button')).not.toBeNull();
  });
});
