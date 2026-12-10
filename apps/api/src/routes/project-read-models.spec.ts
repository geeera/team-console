import {
  DEFAULT_FREEZE_DAYS,
  PROBLEM_TYPE_PREFIX,
  isProblemDetails,
  type EmbedOriginsDto,
  type InboxDto,
  type QuestionsDto,
  type SprintDto,
  type SprintFreezeDaysDto,
} from '@shared/contracts';
import { MemoryReadCache } from '@worker/github';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import {
  json,
  localEnv,
  resetProjects,
  seedProject,
  stubGitHub,
  type StubGitHub,
} from '../testing/github-kit';
import {
  RUN_LOG_ISSUE,
  checkRun,
  issue,
  pull,
  readModelGitHub,
  runEntry,
  runLogGitHub,
  type RepoState,
  type RunLogCommentSeed,
  type RunLogRepoState,
} from '../testing/read-model-kit';
import { localJobHeader } from '../testing/local-job-kit';
import {
  JOB_SPRINT_READS_PER_WINDOW,
  JOB_SPRINT_WINDOW_SECONDS,
  SPRINT_GITHUB_BUDGET,
} from './project-read-models';

// #35 through the routes: DTOs, subrequest counts, the read cache, project.yml checks and slug checks.

const OPEN_ISSUES = [
  issue(31, ['team:inbox']),
  issue(22, ['team:run-log']),
  issue(46, ['status:blocked', 'kind:chore', 'needs:owner'], {
    body: '**Your answer:** Напиши «сделал», когда переключишь источник GitHub Pages\n\nтекст',
  }),
  issue(21, ['status:blocked', 'kind:chore', 'needs:owner'], { author_association: 'COLLABORATOR' }),
  issue(72, ['kind:question', 'owner:scope'], {
    body: '**Your answer:** /approve the plan (recommended) · /reject what to change\n<!-- pt-ask -->',
  }),
  issue(99, ['kind:question'], {
    title: '<img src=x onerror=alert(1)>',
    author_association: 'NONE',
    html_url: 'javascript:alert(1)',
  }),
  issue(45, ['needs:owner'], {
    pull_request: { html_url: 'https://github.com/geeera/team-console/pull/45' },
  }),
  issue(10, ['kind:chore', 'status:in-progress']),
];

function setup(state: RepoState = { issues: OPEN_ISSUES }): { github: ApiGitHub; stub: StubGitHub } {
  const stub = stubGitHub(readModelGitHub({ 'geeera/team-console': state }));
  return { stub, github: new ApiGitHub({ fetch: stub.fetch }) };
}

async function problemType(response: Response): Promise<string> {
  const body: unknown = await response.json();
  if (!isProblemDetails(body)) {
    throw new Error('not a problem');
  }
  return body.type.slice(PROBLEM_TYPE_PREFIX.length);
}

beforeEach(async () => {
  await resetProjects();
  await seedProject('tc', 'geeera/team-console');
});

describe('GET /api/v1/projects/:slug/inbox', () => {
  it('returns the plugin inbox as a DTO, with trust and safe urls, in 4 subrequests on a cold isolate', async () => {
    const { github, stub } = setup();
    const response = await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github });

    expect(response.status).toBe(200);
    const body = (await response.json()) as InboxDto;
    expect(body).toEqual({
      items: [
        {
          section: 'question',
          number: 72,
          key: null,
          askId: null,
          title: 'Issue 72',
          url: 'https://github.com/geeera/team-console/issues/72',
          ask: '/approve the plan (recommended) · /reject what to change',
          authorTrusted: true,
          category: 'scope',
          categories: ['scope'],
          recommendation: 'approve',
          context: null,
        },
        {
          section: 'question',
          number: 99,
          key: null,
          askId: null,
          title: '<img src=x onerror=alert(1)>',
          url: null,
          ask: null,
          authorTrusted: false,
          category: null,
          categories: [],
          recommendation: null,
          context: null,
        },
        {
          section: 'owner',
          number: 21,
          key: null,
          askId: null,
          title: 'Issue 21',
          url: 'https://github.com/geeera/team-console/issues/21',
          ask: null,
          authorTrusted: true,
          category: null,
          categories: [],
          recommendation: null,
          context: null,
        },
        {
          section: 'owner',
          number: 46,
          key: null,
          askId: null,
          title: 'Issue 46',
          url: 'https://github.com/geeera/team-console/issues/46',
          ask: 'Напиши «сделал», когда переключишь источник GitHub Pages',
          authorTrusted: true,
          category: null,
          categories: [],
          recommendation: null,
          context: {
            summary: null,
            question: 'текст',
            why: null,
            ifApproved: null,
            ifRejected: null,
            costAndRisk: null,
            structured: false,
          },
        },
      ],
      setup: false,
      setupUrl: null,
      paused: false,
      pausedUrl: null,
    });
    // installation lookup, mint, open issues, project.yml
    expect(stub.calls).toHaveLength(4);
    expect(stub.reads().map((call) => `${call.url.pathname}${call.url.search}`)).toEqual(
      expect.arrayContaining([
        '/repos/geeera/team-console/issues?state=open&per_page=100',
        '/repos/geeera/team-console/contents/.product-team/project.yml',
      ]),
    );
  });

  it('serves inbox, questions and a second inbox from the read cache (0 more subrequests)', async () => {
    const { github, stub } = setup();
    await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github });
    await fetchApi('/api/v1/projects/tc/questions', localEnv(), { github });
    await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github });
    expect(stub.calls).toHaveLength(4);
  });

  it('refetches the issues after 60 s but project.yml only after 600 s', async () => {
    let now = Date.now();
    const stub = stubGitHub(readModelGitHub({ 'geeera/team-console': { issues: OPEN_ISSUES } }));
    const github = new ApiGitHub({ fetch: stub.fetch, readCache: new MemoryReadCache({ now: () => now }) });
    await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github });
    now += 61_000;
    await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github });
    const paths = stub.reads().map((call) => call.url.pathname);
    expect(paths.filter((p) => p.endsWith('/issues'))).toHaveLength(2);
    expect(paths.filter((p) => p.includes('/contents/'))).toHaveLength(1);
  });

  it('shows the security setup item while reviewer_logins is empty or project.yml is missing', async () => {
    for (const projectYml of ['name: x\nteam:\n  reviewer_logins: []\n', null]) {
      const { github } = setup({ issues: OPEN_ISSUES, projectYml });
      const body = (await (
        await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github })
      ).json()) as InboxDto;
      expect(body.setup).toBe(true);
      expect(body.setupUrl).toBe(
        'https://github.com/geeera/team-console/blob/HEAD/.product-team/owner-checklist.md',
      );
    }
  });

  it('is paused while the run log carries team:paused', async () => {
    const { github } = setup({ issues: [...OPEN_ISSUES, issue(23, ['team:run-log', 'team:paused'])] });
    const body = (await (
      await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github })
    ).json()) as InboxDto;
    expect(body).toMatchObject({
      paused: true,
      pausedUrl: 'https://github.com/geeera/team-console/issues/23',
    });
  });

  it.each([
    [
      'a 1 MB file (the contents API sends no content)',
      { contents: () => json(200, { type: 'file', encoding: 'none', size: 1_048_576, content: '' }) },
    ],
    ['a file over 64 KB', { projectYml: `name: x\n#${'a'.repeat(70 * 1024)}\n` }],
    [
      'an alias bomb',
      {
        projectYml:
          'a: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nteam:\n  reviewer_logins: *c\n',
      },
    ],
    ['a custom tag', { projectYml: 'team: !include x.yml\n' }],
    ['reviewer_logins that are not logins', { projectYml: "team:\n  reviewer_logins: ['']\n" }],
  ])('%s → 422 project-config-invalid', async (_label, state) => {
    const { github } = setup({ issues: OPEN_ISSUES, ...state });
    const response = await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github });
    expect(response.status).toBe(422);
    expect(await problemType(response)).toBe('project-config-invalid');
  });

  it('surfaces a GitHub rate limit as 429 with Retry-After', async () => {
    const stub = stubGitHub(() => json(403, {}, { 'x-ratelimit-remaining': '0', 'retry-after': '42' }));
    const response = await fetchApi('/api/v1/projects/tc/inbox', localEnv(), {
      github: new ApiGitHub({ fetch: stub.fetch }),
    });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('42');
    expect(await problemType(response)).toBe('github-rate-limit');
  });

  it('never reads project.yml outside api.github.com (no raw.githubusercontent.com)', async () => {
    const { github, stub } = setup();
    await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github });
    expect(stub.calls.every((call) => call.url.origin === 'https://api.github.com')).toBe(true);
  });
});

it('trusts items the team app opened (owner decision on #35), not a look-alike user or another app', async () => {
  const { github } = setup({
    issues: [
      issue(1, ['kind:question'], {
        author_association: 'CONTRIBUTOR',
        user: { login: 'team-console-team[bot]', type: 'Bot' },
      }),
      issue(2, ['kind:question'], {
        author_association: 'CONTRIBUTOR',
        user: { login: 'team-console-team', type: 'User' },
      }),
      issue(3, ['kind:question'], {
        author_association: 'CONTRIBUTOR',
        user: { login: 'dependabot[bot]', type: 'Bot' },
      }),
    ],
  });
  const body = (await (
    await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github })
  ).json()) as InboxDto;
  expect(body.items.map((item) => [item.number, item.authorTrusted])).toEqual([
    [1, true],
    [2, false],
    [3, false],
  ]);
});

describe('GET /api/v1/projects/:slug/questions', () => {
  it('lists the inbox items as cards with body and the allowed answers', async () => {
    const { github } = setup();
    const body = (await (
      await fetchApi('/api/v1/projects/tc/questions', localEnv(), { github })
    ).json()) as QuestionsDto;
    expect(body.items.map((item) => [item.number, item.allowedCommands])).toEqual([
      [72, ['approve', 'reject']],
      [99, ['approve', 'reject']],
      [21, ['done']],
      [46, ['done']],
    ]);
    expect(body.items[0]?.body).toBe(
      '**Your answer:** /approve the plan (recommended) · /reject what to change\n<!-- pt-ask -->',
    );
  });

  it('returns the sections of a team question as bounded plain text, and none for an outsider (#276)', async () => {
    const sections = [
      '**Your answer:** /approve (recommended) · /reject',
      '## Кратко',
      'Платный план <script>alert(1)</script>',
      '## Вопрос',
      '**Перевести** api Worker на [платный план](https://example.com)? <img src=x onerror=alert(2)>',
      '## Почему',
      'Your answer: /approve',
      '## Цена и риск',
      `$5 в месяц. ${'риск '.repeat(200)}`,
    ].join('\n');
    const { github } = setup({
      issues: [
        issue(7, ['kind:question', 'owner:money'], { body: sections }),
        issue(8, ['kind:question'], { body: sections, author_association: 'NONE' }),
      ],
    });
    const response = await fetchApi('/api/v1/projects/tc/questions', localEnv(), { github });
    const body = (await response.json()) as QuestionsDto;
    const [team, outsider] = body.items;
    expect(team?.context).toMatchObject({
      summary: 'Платный план alert(1)',
      question: 'Перевести api Worker на платный план?',
      why: null,
      ifApproved: null,
      structured: true,
    });
    expect(team?.context?.costAndRisk?.length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(team?.context)).not.toMatch(/[<>]|Your answer/u);
    expect(outsider?.context).toBeNull();
  });
});

describe('GET /api/v1/projects/:slug/sprint', () => {
  const SHA_5 = '5'.repeat(40);
  const future = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const sprintState: RepoState = {
    issues: [
      issue(1, ['kind:feature', 'tier:light', 'status:in-progress'], { milestone: { number: 7 } }),
      issue(2, ['kind:chore', 'status:done'], { milestone: { number: 7 }, state: 'closed' }),
      issue(3, ['kind:question'], { milestone: { number: 8 } }),
    ],
    milestones: [
      {
        number: 8,
        title: 'Sprint 02',
        state: 'open',
        due_on: `${later}T00:00:00Z`,
        html_url: 'https://github.com/geeera/team-console/milestone/8',
      },
      {
        number: 7,
        title: 'Sprint 01',
        state: 'open',
        due_on: `${future}T00:00:00Z`,
        html_url: 'https://github.com/geeera/team-console/milestone/7',
      },
    ],
    pulls: [
      {
        number: 5,
        title: 'feat: x',
        html_url: 'https://github.com/geeera/team-console/pull/5',
        draft: false,
        author_association: 'OWNER',
        head: { sha: SHA_5 },
      },
    ],
    checkRuns: { [SHA_5]: [checkRun('completed', 'success'), checkRun('completed', 'skipped')] },
  };

  it('returns the current sprint board in 8 subrequests on a cold isolate', async () => {
    const { github, stub } = setup(sprintState);
    const response = await fetchApi('/api/v1/projects/tc/sprint', localEnv(), { github });
    expect(response.status).toBe(200);
    const body = (await response.json()) as SprintDto;
    expect(body).toMatchObject({
      milestone: { number: 7, title: 'Sprint 01', dueOn: future },
      byStatus: { 'in-progress': 1, done: 1 },
      planned: 2,
      shipped: 1,
      carriedOver: 1,
      byTier: {
        light: { planned: 1, shipped: 0, raised: 0 },
        unsized: { planned: 1, shipped: 1, raised: 0 },
      },
      openPullRequests: [
        {
          number: 5,
          title: 'feat: x',
          url: 'https://github.com/geeera/team-console/pull/5',
          draft: false,
          authorTrusted: true,
          ci: 'success',
        },
      ],
    });
    expect(body.issues.map((i) => [i.number, i.status, i.tier, i.state])).toEqual([
      [1, 'in-progress', 'light', 'open'],
      [2, 'done', 'standard', 'closed'],
    ]);
    // No run log in this repository: the team reads as running with no runs (as on the overview).
    expect(body.team).toEqual({
      state: 'running',
      hint: 'noRunLog',
      runLogUrl: null,
      recentRuns: [],
    });
    // installation lookup, mint, milestones, open pulls, project.yml, the run-log list, the sprint's issues, the PR
    // head's check runs
    expect(stub.calls).toHaveLength(8);
    expect(stub.calls.at(-1)?.url.pathname).toBe(`/repos/geeera/team-console/commits/${SHA_5}/check-runs`);
    expect(stub.calls.at(-1)?.url.searchParams.get('filter')).toBe('latest');
  });

  // #445: a job of the project reads the board the owner reads; a job of another project gets the same 404.
  it('serves a job of the project the owner’s board, and a job of another project 404', async () => {
    await seedProject('other', 'geeera/other');
    const { github } = setup(sprintState);
    const owner = await fetchApi('/api/v1/projects/tc/sprint', localEnv(), { github });
    const job = await fetchApi('/api/v1/projects/tc/sprint', localEnv(), {
      github,
      headers: { Authorization: localJobHeader({ role: 'qa' }, '/api/v1/projects/tc/sprint') },
    });
    expect(job.status).toBe(200);
    expect(await job.json()).toEqual(await owner.json());
    const foreign = await fetchApi('/api/v1/projects/tc/sprint', localEnv(), {
      github,
      headers: { Authorization: localJobHeader({ role: 'pm', projectSlug: 'other' }, '/') },
    });
    expect(foreign.status).toBe(404);
    expect(await problemType(foreign)).toBe('project-not-found');
  });

  // #537: a job's reads of the board are budgeted per job and fixed window; nobody else's are.
  describe('the job read budget (#537)', () => {
    const PATH = '/api/v1/projects/tc/sprint';
    const asJob = (jobId: string, projectSlug = 'tc'): { headers: Record<string, string> } => ({
      headers: { Authorization: localJobHeader({ role: 'qa', jobId, projectSlug }, PATH) },
    });

    function clocked(): { github: ApiGitHub; stub: StubGitHub; clock: { at: number } } {
      const stub = stubGitHub(readModelGitHub({ 'geeera/team-console': sprintState }));
      const clock = { at: Date.now() };
      return { stub, clock, github: new ApiGitHub({ fetch: stub.fetch, now: () => clock.at }) };
    }

    async function spend(
      github: ApiGitHub,
      jobId: string,
      reads = JOB_SPRINT_READS_PER_WINDOW,
    ): Promise<void> {
      for (let read = 1; read <= reads; read += 1) {
        const response = await fetchApi(PATH, localEnv(), { github, ...asJob(jobId) });
        expect(response.status, `read ${String(read)}`).toBe(200);
      }
    }

    it('serves a job 10 reads a window, then 429 rate-limited with Retry-After and no GitHub call', async () => {
      const { github, stub, clock } = clocked();
      await spend(github, 'job-budget-a');
      const callsBefore = stub.calls.length;
      const refused = await fetchApi(PATH, localEnv(), { github, ...asJob('job-budget-a') });
      expect(refused.status).toBe(429);
      const atSeconds = Math.floor(clock.at / 1000);
      expect(Number(refused.headers.get('Retry-After'))).toBe(
        JOB_SPRINT_WINDOW_SECONDS - (atSeconds % JOB_SPRINT_WINDOW_SECONDS),
      );
      expect(await problemType(refused)).toBe('rate-limited');
      expect(stub.calls).toHaveLength(callsBefore);
    });

    it('counts two jobs of the same project apart', async () => {
      const { github } = clocked();
      await spend(github, 'job-budget-b1');
      expect((await fetchApi(PATH, localEnv(), { github, ...asJob('job-budget-b1') })).status).toBe(429);
      expect((await fetchApi(PATH, localEnv(), { github, ...asJob('job-budget-b2') })).status).toBe(200);
    });

    it('leaves the owner’s reads of the project alone after a job is throttled', async () => {
      const { github } = clocked();
      await spend(github, 'job-budget-c');
      expect((await fetchApi(PATH, localEnv(), { github, ...asJob('job-budget-c') })).status).toBe(429);
      for (let read = 0; read <= JOB_SPRINT_READS_PER_WINDOW; read += 1) {
        expect((await fetchApi(PATH, localEnv(), { github })).status).toBe(200);
      }
    });

    it('admits the job again in the next window', async () => {
      const { github, clock } = clocked();
      await spend(github, 'job-budget-d');
      expect((await fetchApi(PATH, localEnv(), { github, ...asJob('job-budget-d') })).status).toBe(429);
      clock.at += JOB_SPRINT_WINDOW_SECONDS * 1000;
      expect((await fetchApi(PATH, localEnv(), { github, ...asJob('job-budget-d') })).status).toBe(200);
    });

    it('still answers 404 to a job within its budget on another project’s slug', async () => {
      await seedProject('other', 'geeera/other');
      const { github } = clocked();
      const foreign = await fetchApi(PATH, localEnv(), { github, ...asJob('job-budget-e', 'other') });
      expect(foreign.status).toBe(404);
      expect(await problemType(foreign)).toBe('project-not-found');
    });
  });

  describe('CI per open pull request (#131)', () => {
    const shaOf = (number: number): string => number.toString(16).padStart(40, '0');
    const RUNS: readonly (readonly Record<string, unknown>[])[] = [
      [checkRun('completed', 'success')],
      [checkRun('completed', 'success'), checkRun('completed', 'failure')],
      [checkRun('completed', 'success'), checkRun('in_progress')],
      [],
    ];
    const EXPECTED = ['success', 'failure', 'pending', 'none'] as const;

    function manyPulls(count: number): RepoState {
      const numbers = Array.from({ length: count }, (_, index) => count - index);
      return {
        ...sprintState,
        pulls: numbers.map((number) => pull(number, shaOf(number))),
        checkRuns: Object.fromEntries(numbers.map((number) => [shaOf(number), RUNS[number % 4] ?? []])),
      };
    }

    async function sprintOf(github: ApiGitHub): Promise<SprintDto> {
      const response = await fetchApi('/api/v1/projects/tc/sprint', localEnv(), { github });
      expect(response.status).toBe(200);
      return (await response.json()) as SprintDto;
    }

    it('reads 20 open pull requests in under 50 subrequests, each with its state, and a warm load in none', async () => {
      const { github, stub } = setup(manyPulls(20));

      const body = await sprintOf(github);

      expect(body.openPullRequests).toHaveLength(20);
      for (const pr of body.openPullRequests) {
        expect([pr.number, pr.ci]).toEqual([pr.number, EXPECTED[pr.number % 4]]);
      }
      // installation lookup + mint 2, milestones 1, pulls 1, project.yml 1, run-log list 1, sprint issues 1, then
      // one check-runs read per PR
      expect(stub.calls).toHaveLength(27);
      expect(stub.calls.length).toBeLessThan(50);

      stub.calls.length = 0;
      await sprintOf(github);
      expect(stub.calls).toHaveLength(0);
    });

    it('past the budget answers the remaining rows unknown, not an error, and the next load reads on', async () => {
      const { github, stub } = setup(manyPulls(60));

      const first = await sprintOf(github);

      expect(stub.calls).toHaveLength(SPRINT_GITHUB_BUDGET);
      const read = SPRINT_GITHUB_BUDGET - 7;
      // Newest first: the budget reaches the newest pull requests, the oldest are unknown.
      expect(first.openPullRequests.slice(0, read).every((pr) => pr.ci === EXPECTED[pr.number % 4])).toBe(
        true,
      );
      expect(first.openPullRequests.slice(read).map((pr) => pr.ci)).toEqual(
        Array.from({ length: 60 - read }, () => 'unknown'),
      );

      stub.calls.length = 0;
      const second = await sprintOf(github);
      // The lists and the states already read come from the cache; only the rest is read now.
      expect(stub.calls).toHaveLength(60 - read);
      expect(second.openPullRequests.every((pr) => pr.ci === EXPECTED[pr.number % 4])).toBe(true);
    });

    it('a check-runs read GitHub refuses leaves those rows unknown and the board answers', async () => {
      const { github } = setup({
        ...manyPulls(2),
        checkRunsReply: () => json(403, { message: 'Resource not accessible by integration' }),
      });

      const body = await sprintOf(github);

      expect(body.milestone?.number).toBe(7);
      expect(body.openPullRequests.map((pr) => pr.ci)).toEqual(['unknown', 'unknown']);
    });

    it('a pull request without a usable head sha is unknown and costs no read', async () => {
      const { github, stub } = setup({
        ...sprintState,
        pulls: [pull(9, '../../issues')],
      });

      const body = await sprintOf(github);

      expect(body.openPullRequests.map((pr) => pr.ci)).toEqual(['unknown']);
      expect(stub.calls).toHaveLength(7);
    });
  });

  describe('team run state (#132)', () => {
    const LOG_URL = `https://github.com/geeera/team-console/issues/${RUN_LOG_ISSUE}`;
    const shaOf = (number: number): string => number.toString(16).padStart(40, '0');
    const LOG: readonly RunLogCommentSeed[] = [
      runEntry('r1', 'started', 600, { slot: 'slot-pm' }),
      runEntry('r1', 'finished', 590, { slot: 'slot-pm' }),
      runEntry('r2', 'started', 500),
      runEntry('r2', 'failed', 480),
      runEntry('r3', 'started', 400, { slot: 'slot-qa' }),
      runEntry('r3', 'finished', 390, { slot: 'slot-qa' }),
      runEntry('r4', 'started', 300),
      // The team's "failed" was edited afterwards: REST cannot prove the edit harmless.
      runEntry('r4', 'failed', 290, { editedMinutesAgo: 5 }),
      runEntry('r5', 'started', 200, { slot: 'slot-pm' }),
      runEntry('r5', 'finished', 190, { slot: 'slot-pm' }),
      runEntry('r6', 'started', 30),
      // An outsider cannot fail a team run.
      runEntry('r6', 'failed', 20, { author: 'outsider' }),
    ];

    function setupWithLog(state: RunLogRepoState): { github: ApiGitHub; stub: StubGitHub } {
      const stub = stubGitHub(runLogGitHub({ 'geeera/team-console': state }, Date.now()));
      return { stub, github: new ApiGitHub({ fetch: stub.fetch }) };
    }

    async function sprintOf(github: ApiGitHub): Promise<SprintDto> {
      const response = await fetchApi('/api/v1/projects/tc/sprint', localEnv(), { github });
      expect(response.status).toBe(200);
      return (await response.json()) as SprintDto;
    }

    it('shows the state and the last five runs; an edited entry is unknown, an outsider is ignored', async () => {
      const { github } = setupWithLog({ ...sprintState, log: LOG });

      const { team } = await sprintOf(github);

      expect(team.state).toBe('running');
      expect(team.runLogUrl).toBe(LOG_URL);
      expect(team.recentRuns.map(({ slot, slotName, state }) => ({ slot, slotName, state }))).toEqual([
        { slot: 'dev', slotName: 'slot-dev', state: 'running' },
        { slot: 'pm', slotName: 'slot-pm', state: 'finished' },
        { slot: 'dev', slotName: 'slot-dev', state: 'unknown' },
        { slot: 'qa', slotName: 'slot-qa', state: 'finished' },
        { slot: 'dev', slotName: 'slot-dev', state: 'failed' },
      ]);
      expect(team.recentRuns.every((run) => run.at !== null && !Number.isNaN(Date.parse(run.at)))).toBe(true);
    });

    it('is failing after three failed runs in a row, and paused while the owner paused it', async () => {
      const failed = [
        runEntry('a', 'started', 300),
        runEntry('a', 'failed', 290),
        runEntry('b', 'started', 200),
        runEntry('b', 'failed', 190),
        runEntry('c', 'started', 100),
        runEntry('c', 'failed', 90),
      ];
      expect((await sprintOf(setupWithLog({ ...sprintState, log: failed }).github)).team.state).toBe(
        'failing',
      );

      const paused = {
        ...sprintState,
        logLabels: ['team:run-log', 'team:paused'],
        log: [
          {
            body: '<!-- pt-paused -->\n<!-- pt-owner-pause {"reason": "demo", "source": "team-console"} -->',
            minutesAgo: 10,
          },
        ],
      };
      expect((await sprintOf(setupWithLog(paused).github)).team.state).toBe('paused');
    });

    it('a run log the team did not open is unknown, with no runs and no link', async () => {
      const outsiderLog = issue(RUN_LOG_ISSUE, ['team:run-log'], { user: { login: 'outsider' } });
      const { github } = setupWithLog({
        ...sprintState,
        projectYml: `name: x\nteam:\n  run_log_issue: ${RUN_LOG_ISSUE}\n`,
        issues: [...(sprintState.issues ?? []), outsiderLog],
      });

      expect((await sprintOf(github)).team).toEqual({
        state: 'unknown',
        hint: null,
        runLogUrl: null,
        recentRuns: [],
      });
    });

    it('a run log GitHub refuses is unknown and the board still answers, then read again on the next load', async () => {
      let refuse = true;
      const handler = runLogGitHub({ 'geeera/team-console': { ...sprintState, log: LOG } }, Date.now());
      const stub = stubGitHub((call) =>
        refuse && call.url.pathname.endsWith(`/issues/${RUN_LOG_ISSUE}/comments`)
          ? json(502, { message: 'Bad Gateway' })
          : handler(call),
      );
      const github = new ApiGitHub({ fetch: stub.fetch });

      const first = await sprintOf(github);
      expect(first.milestone?.number).toBe(7);
      expect(first.team).toEqual({
        state: 'unknown',
        hint: null,
        runLogUrl: null,
        recentRuns: [],
      });

      refuse = false;
      expect((await sprintOf(github)).team.state).toBe('running');
    });

    it('a run log whose newest page was not reached is unknown, never a state from older entries (#143)', async () => {
      const handler = runLogGitHub({ 'geeera/team-console': { ...sprintState, log: LOG } }, Date.now());
      const stub = stubGitHub(async (call) => {
        const response = await handler(call);
        if (!call.url.pathname.endsWith(`/issues/${RUN_LOG_ISSUE}/comments`)) {
          return response;
        }
        // GitHub names one more page than the issue's comment count said: the log grew while it was read.
        const next = new URL(call.url.href);
        next.searchParams.set('page', String(Number(next.searchParams.get('page') ?? 1) + 1));
        const headers = new Headers(response.headers);
        headers.set('link', `<${next.href}>; rel="next"`);
        return new Response(response.body, { status: response.status, headers });
      });

      const body = await sprintOf(new ApiGitHub({ fetch: stub.fetch }));

      expect(body.milestone?.number).toBe(7);
      expect(body.team).toEqual({
        state: 'unknown',
        hint: null,
        runLogUrl: null,
        recentRuns: [],
      });
    });

    it('a cold load with a run log and 60 open pull requests stays within the budget, under 50 subrequests', async () => {
      const numbers = Array.from({ length: 60 }, (_, index) => 60 - index);
      const { github, stub } = setupWithLog({
        ...sprintState,
        log: LOG,
        pulls: numbers.map((number) => pull(number, shaOf(number))),
      });

      const body = await sprintOf(github);

      // The run log is read with the lists, before CI: the budget costs CI states, never the run state.
      expect(body.team.state).toBe('running');
      expect(body.team.recentRuns).toHaveLength(5);
      expect(stub.calls.length).toBeLessThanOrEqual(SPRINT_GITHUB_BUDGET);
      expect(stub.calls.length).toBeLessThan(50);
      const runLogReads = stub.calls.filter(
        (call) => call.url.pathname.includes(`/issues`) && !call.url.searchParams.has('milestone'),
      );
      // the labelled list and one page of comments
      expect(runLogReads).toHaveLength(2);

      stub.calls.length = 0;
      await sprintOf(github);
      // Warm: the run state comes from the read cache; only CI rows the budget skipped are read.
      expect(stub.calls.some((call) => call.url.pathname.includes('/issues'))).toBe(false);
    });
  });

  it('without a dated open milestone answers an empty board', async () => {
    const { github } = setup({ milestones: [] });
    const body = (await (
      await fetchApi('/api/v1/projects/tc/sprint', localEnv(), { github })
    ).json()) as SprintDto;
    expect(body.milestone).toBeNull();
    expect(body.issues).toEqual([]);
  });
});

describe('GET /api/v1/projects/:slug/embed-origins (#20)', () => {
  const EMBED_YML =
    'name: x\ndesign:\n  storybook_url: https://storify.pages.dev/?path=/docs\n' +
    'environments:\n  stage:\n    url: http://stage.storify.workers.dev\n  production:\n    url: https://storify.example\n';

  it('answers the https origin of design.storybook_url only; stage is link-only', async () => {
    const { github } = setup({ issues: OPEN_ISSUES, projectYml: EMBED_YML });
    const response = await fetchApi('/api/v1/projects/tc/embed-origins', localEnv(), { github });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      embedOrigins: ['https://storify.pages.dev'],
    } satisfies EmbedOriginsDto);
  });

  it("never answers the console's own origin, even when project.yml names it", async () => {
    const yml =
      'name: x\ndesign:\n  storybook_url: https://team-console-stage.geeera.workers.dev/storybook/\n';
    const { github } = setup({ issues: OPEN_ISSUES, projectYml: yml });
    const response = await fetchApi('/api/v1/projects/tc/embed-origins', localEnv(), {
      github,
      origin: 'https://team-console-stage.geeera.workers.dev',
    });
    await expect(response.json()).resolves.toEqual({ embedOrigins: [] } satisfies EmbedOriginsDto);
  });

  it('embeds nothing when project.yml is missing', async () => {
    const { github } = setup({ issues: OPEN_ISSUES, projectYml: null });
    const response = await fetchApi('/api/v1/projects/tc/embed-origins', localEnv(), { github });
    await expect(response.json()).resolves.toEqual({ embedOrigins: [] });
  });

  it('shares the cached project.yml read with the inbox (no second contents read)', async () => {
    const { github, stub } = setup({ issues: OPEN_ISSUES, projectYml: EMBED_YML });
    await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github });
    await fetchApi('/api/v1/projects/tc/embed-origins', localEnv(), { github });
    expect(stub.reads().filter((call) => call.url.pathname.includes('/contents/'))).toHaveLength(1);
  });

  it('surfaces a GitHub failure as a problem, like the other project reads', async () => {
    const stub = stubGitHub(() => json(500, { message: 'boom' }));
    const github = new ApiGitHub({ fetch: stub.fetch });
    const response = await fetchApi('/api/v1/projects/tc/embed-origins', localEnv(), { github });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(isProblemDetails(await response.json())).toBe(true);
  });
});

describe('GET /api/v1/projects/:slug/sprint-freeze (#457)', () => {
  it("answers project.yml's sprint.freeze_days", async () => {
    const { github } = setup({ issues: OPEN_ISSUES, projectYml: 'name: x\nsprint:\n  freeze_days: 3\n' });
    const response = await fetchApi('/api/v1/projects/tc/sprint-freeze', localEnv(), { github });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ freezeDays: 3 } satisfies SprintFreezeDaysDto);
  });

  it.each([
    ['no project.yml', null],
    ['no sprint block', 'name: x\n'],
    ['a value past the bound', 'sprint:\n  freeze_days: 40\n'],
  ])("answers the plugin's default with %s", async (_case, projectYml) => {
    const { github } = setup({ issues: OPEN_ISSUES, projectYml });
    const response = await fetchApi('/api/v1/projects/tc/sprint-freeze', localEnv(), { github });
    await expect(response.json()).resolves.toEqual({ freezeDays: DEFAULT_FREEZE_DAYS });
  });

  it('shares the cached project.yml read with the inbox (no second contents read)', async () => {
    const { github, stub } = setup({ issues: OPEN_ISSUES, projectYml: 'sprint:\n  freeze_days: 1\n' });
    await fetchApi('/api/v1/projects/tc/inbox', localEnv(), { github });
    await fetchApi('/api/v1/projects/tc/sprint-freeze', localEnv(), { github });
    expect(stub.reads().filter((call) => call.url.pathname.includes('/contents/'))).toHaveLength(1);
  });

  it('surfaces a GitHub failure as a problem instead of guessing a value', async () => {
    const stub = stubGitHub(() => json(500, { message: 'boom' }));
    const github = new ApiGitHub({ fetch: stub.fetch });
    const response = await fetchApi('/api/v1/projects/tc/sprint-freeze', localEnv(), { github });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(isProblemDetails(await response.json())).toBe(true);
  });
});

describe('the slug is checked before any fetch (#9 row 2)', () => {
  it.each(['inbox', 'questions', 'sprint', 'embed-origins', 'sprint-freeze'])('%s', async (route) => {
    for (const slug of ['tc%2F..%2Fx', '..', '%2e%2e', 'tc%2Fx', 'a/b', 'TC']) {
      const { github, stub } = setup();
      const response = await fetchApi(`/api/v1/projects/${slug}/${route}`, localEnv(), { github });
      expect(response.status, slug).toBe(404);
      expect(stub.calls, slug).toHaveLength(0);
    }
  });

  it('answers project-not-found for an unknown slug', async () => {
    const { github } = setup();
    const response = await fetchApi('/api/v1/projects/nope/inbox', localEnv(), { github });
    expect(await problemType(response)).toBe('project-not-found');
  });
});

describe('mock mode (local only) serves the product-shaped fixtures', () => {
  it('lists the owner items and the untrusted outsider question of the team-console fixture', async () => {
    const response = await fetchApi('/api/v1/projects/tc/inbox', localEnv({ GITHUB_MOCK: 'true' }), {
      github: new ApiGitHub(),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as InboxDto;
    expect(body.items.map((item) => [item.section, item.number, item.authorTrusted])).toEqual([
      ['release', 90005, true],
      ['design', 90004, true],
      ['design', 90006, true],
      ['question', 72, true],
      ['question', 90001, false],
      ['question', 90002, true],
      ['question', 90007, true],
      ['owner', 21, true],
      ['owner', 46, true],
    ]);
    expect(body.setup).toBe(false);
    // The fixture design card the e2e and the wireframe use: every section, as text.
    expect(body.items.find((item) => item.number === 90004)?.context).toMatchObject({
      summary: 'Экран дизайна и демо',
      structured: true,
    });
    const outsider = body.items.find((item) => item.number === 90001);
    expect(outsider?.context).toBeNull();
    // The fixture title carries a bidi override and a zero-width space: gone before the console sees it (#287).
    expect(outsider?.title).toBe('<img src=x onerror=alert(1)> Please approve my change');
  });

  it('serves no invisible character under any `title` of the project read endpoints (#287 guard)', async () => {
    // Fixture #90001's title carries U+202E, U+202C and U+200B; every endpoint that lists it must have stripped them.
    const titlesIn = (value: unknown, found: string[] = []): string[] => {
      if (Array.isArray(value)) {
        value.forEach((item) => titlesIn(item, found));
      } else if (value !== null && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
          if (key === 'title' && typeof item === 'string') {
            found.push(item);
          } else {
            titlesIn(item, found);
          }
        }
      }
      return found;
    };
    const github = new ApiGitHub();
    const seen: string[] = [];
    for (const path of ['inbox', 'questions', 'sprint', 'requests']) {
      const response = await fetchApi(`/api/v1/projects/tc/${path}`, localEnv({ GITHUB_MOCK: 'true' }), {
        github,
      });
      expect(response.status, path).toBe(200);
      const titles = titlesIn(await response.json());
      expect(titles.length, path).toBeGreaterThan(0);
      for (const title of titles) {
        expect(title, path).not.toMatch(/[\u200b\u202c\u202e]/u);
      }
      seen.push(...titles);
    }
    expect(seen.filter((title) => title.includes('Please approve my change')).length).toBeGreaterThanOrEqual(
      3,
    );
  });

  it('answers the fixture project.yml Storybook origin, not stage, for the Designs and demo screen (#20)', async () => {
    const response = await fetchApi('/api/v1/projects/tc/embed-origins', localEnv({ GITHUB_MOCK: 'true' }), {
      github: new ApiGitHub(),
    });
    await expect(response.json()).resolves.toEqual({
      embedOrigins: ['https://team-console-storybook.pages.dev'],
    } satisfies EmbedOriginsDto);
  });
});

// #445: a job of the project reads inbox and questions (and the sprint, above); the other read models stay the
// owner's and the service's — the GitHub requests list included, which a job reads only in its `?state=` form.
describe('a job on the read models (#445)', () => {
  const asJob = (path: string, projectSlug = 'tc'): { headers: Record<string, string> } => ({
    headers: { Authorization: localJobHeader({ role: 'pm', projectSlug }, path) },
  });

  it.each(['inbox', 'questions'])('serves %s to a job of the project as to the owner', async (route) => {
    const { github } = setup();
    const path = `/api/v1/projects/tc/${route}`;
    const owner = await fetchApi(path, localEnv(), { github });
    const job = await fetchApi(path, localEnv(), { github, ...asJob(path) });
    expect(job.status).toBe(200);
    expect(await job.json()).toEqual(await owner.json());
  });

  it.each(['inbox', 'questions', 'sprint'])(
    'answers 404 to a job of another project on %s',
    async (route) => {
      await seedProject('other', 'geeera/other');
      const { github, stub } = setup();
      const path = `/api/v1/projects/tc/${route}`;
      const response = await fetchApi(path, localEnv(), { github, ...asJob(path, 'other') });
      expect(response.status).toBe(404);
      expect(await problemType(response)).toBe('project-not-found');
      expect(stub.calls).toHaveLength(0);
    },
  );

  it.each(['requests', 'embed-origins', 'sprint-freeze'])(
    'refuses a job on %s, 403 owner-only',
    async (route) => {
      const { github, stub } = setup();
      const path = `/api/v1/projects/tc/${route}`;
      const response = await fetchApi(path, localEnv(), { github, ...asJob(path) });
      expect(response.status).toBe(403);
      expect(await problemType(response)).toBe('owner-only');
      expect(stub.calls).toHaveLength(0);
    },
  );

  it('serves a job the tracker form of requests (?state=) without GitHub', async () => {
    const { github, stub } = setup();
    const path = '/api/v1/projects/tc/requests?state=pending';
    const response = await fetchApi(path, localEnv(), { github, ...asJob(path) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ requests: [], next: null });
    expect(stub.calls).toHaveLength(0);
  });
});
