import { isGoalDto, type GoalDto } from '@shared/contracts';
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
import { issue, readModelGitHub, type RepoState } from '../testing/read-model-kit';
import { seedAsk, seedItem, seedTrackerProject, send } from '../testing/tracker-kit';
import { GOAL_BLOCKER_READS } from '../read-models/goal-facts';
import { GOAL_GITHUB_BUDGET } from './goal';

// #1324: «До цели» through the whole app: the GitHub reader under its budget, and the console tracker's D1 reader.

const REPO = 'geeera/team-console';
const DAY_MS = 86_400_000;
const future = new Date(Date.now() + 10 * DAY_MS).toISOString().slice(0, 10);

function setup(state: RepoState): { github: ApiGitHub; stub: StubGitHub } {
  const stub = stubGitHub(readModelGitHub({ [REPO]: state }));
  return { stub, github: new ApiGitHub({ fetch: stub.fetch }) };
}

async function goalOf(github: ApiGitHub, slug = 'tc'): Promise<GoalDto> {
  const response = await fetchApi(`/api/v1/projects/${slug}/goal`, localEnv(), { github });
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body: unknown = await response.json();
  expect(isGoalDto(body)).toBe(true);
  return body as GoalDto;
}

const noDependencies = { blocked_by: 0, total_blocked_by: 0, blocking: 0, total_blocking: 0 };
const blockedBy = (open: number): Record<string, unknown> => ({
  issue_dependencies_summary: { ...noDependencies, blocked_by: open, total_blocked_by: open },
});
const linked = (total: number, completed: number): Record<string, unknown> => ({
  sub_issues_summary: { total, completed, percent_completed: 0 },
  issue_dependencies_summary: noDependencies,
});
const plain = { issue_dependencies_summary: noDependencies };

const WORLD: RepoState = {
  issues: [
    issue(1, ['kind:feature', 'status:approved'], { milestone: { number: 7 }, ...plain }),
    issue(2, ['kind:chore', 'status:done'], { milestone: { number: 7 }, state: 'closed', ...plain }),
    issue(3, ['kind:feature', 'status:blocked', 'needs:owner'], {
      body: '**Your answer:** /approve (recommended) · /reject why',
      ...plain,
    }),
    issue(4, ['kind:feature', 'blocked:external'], plain),
    issue(5, ['kind:feature', 'status:approved'], blockedBy(1)),
    issue(9, ['epic'], linked(4, 1)),
    issue(10, ['epic'], linked(0, 0)),
    issue(22, ['team:run-log'], plain),
  ],
  milestones: [
    {
      number: 7,
      title: 'Sprint 07',
      state: 'open',
      due_on: `${future}T00:00:00Z`,
      html_url: `https://github.com/${REPO}/milestone/7`,
      open_issues: 1,
    },
    {
      number: 6,
      title: 'Sprint 06',
      state: 'closed',
      due_on: '2026-11-01T00:00:00Z',
      html_url: `https://github.com/${REPO}/milestone/6`,
      open_issues: 2,
    },
  ],
  blockedBy: { 5: [issue(40, ['kind:chore'], { title: 'The blocker' })] },
};

describe('GET …/goal on GitHub Issues', () => {
  // Console-tracker rows are append-only, so only these cases reset the registry; the others seed unique projects.
  beforeEach(async () => {
    await resetProjects();
    await seedProject('tc', REPO);
  });

  it('answers the goal, the groups, the epics and the rules from the tracker', async () => {
    const { github, stub } = setup(WORLD);
    const goal = await goalOf(github);
    expect(goal.sources).toEqual({
      sprint: 'ok',
      openItems: 'ok',
      milestones: 'ok',
      blockers: 'ok',
      jobs: 'ok',
    });
    expect(goal.sprint).toEqual({
      number: 7,
      title: 'Sprint 07',
      dueOn: future,
      planned: 2,
      shipped: 1,
      complete: true,
    });
    expect(goal.inTheWay.owner.items.map(({ number }) => number)).toEqual([3]);
    expect(goal.inTheWay.external.items.map(({ number }) => number)).toEqual([4]);
    expect(goal.inTheWay.dependency.items).toEqual([
      {
        number: 5,
        key: null,
        title: 'Issue 5',
        url: `https://github.com/${REPO}/issues/5`,
        blocker: { number: 40, key: null, title: 'The blocker', url: `https://github.com/${REPO}/issues/40` },
      },
    ]);
    expect(goal.epics.items.map(({ number, done, total }) => [number, done, total])).toEqual([
      [9, 1, 4],
      [10, 0, 0],
    ]);
    expect(goal.next.items.map(({ number, reason }) => [number, reason])).toEqual([[1, 'planned']]);
    expect(
      goal.discrepancies.items.map(({ rule, item, sprint }) => [rule, item?.number ?? sprint?.number]),
    ).toEqual([
      ['epic-unlinked', 10],
      ['closed-sprint-open', 6],
    ]);
    // The run log is the team's bookkeeping, never an item on this screen.
    expect(JSON.stringify(goal)).not.toContain('"number":22');
    // installation lookup, mint, milestones, open issues, project.yml, the sprint's issues, one blocker
    expect(stub.calls).toHaveLength(7);
    expect(stub.calls.length).toBeLessThanOrEqual(GOAL_GITHUB_BUDGET);
  });

  it('names at most the blocker cap and says the rest were not read, the count exact', async () => {
    const many = Array.from({ length: GOAL_BLOCKER_READS + 2 }, (_, index) =>
      issue(100 + index, ['kind:feature'], blockedBy(1)),
    );
    const { github } = setup({
      issues: many,
      milestones: [],
      blockedBy: Object.fromEntries(many.map((_, index) => [100 + index, [issue(40, [])]])),
    });
    const goal = await goalOf(github);
    expect(goal.sources.blockers).toBe('truncated');
    expect(goal.inTheWay.dependency.count).toBe(GOAL_BLOCKER_READS + 2);
    expect(goal.inTheWay.dependency.items.filter((item) => item.blocker === 'unread')).toHaveLength(2);
  });

  it('says the dependencies were not read when GitHub refuses them, never fewer', async () => {
    const { github } = setup({
      ...WORLD,
      blockedByReply: () => json(404, { message: 'Not Found' }),
    });
    const goal = await goalOf(github);
    expect(goal.sources.blockers).toBe('failed');
    expect(goal.inTheWay.dependency).toMatchObject({ count: 1, complete: false });
    expect(goal.inTheWay.dependency.items[0]?.blocker).toBe('unread');
  });

  it('never names a blocker from another repository', async () => {
    const elsewhere = issue(7, [], {
      title: 'Private elsewhere',
      html_url: 'https://github.com/someone/private/issues/7',
    });
    const { github } = setup({ ...WORLD, blockedBy: { 5: [elsewhere] } });
    const goal = await goalOf(github);
    expect(goal.inTheWay.dependency.count).toBe(1);
    expect(JSON.stringify(goal)).not.toContain('Private elsewhere');
    // Counted, but shown unnamed (`unread`), as a blocker the console may not read.
    expect(goal.inTheWay.dependency.items[0]?.blocker).toBe('unread');
  });

  it('reads a list row without the summaries as not read in full', async () => {
    const { github } = setup({ issues: [issue(1, ['epic'])], milestones: [] });
    const goal = await goalOf(github);
    expect(goal.sprint).toBeNull();
    expect(goal.epics.complete).toBe(false);
    expect(goal.inTheWay.dependency.complete).toBe(false);
    // An epic whose links were not read is never called unlinked.
    expect(goal.discrepancies.total).toBe(0);
  });

  it('answers 404 for a project outside the scope, as every project route does', async () => {
    const { github } = setup(WORLD);
    const response = await fetchApi('/api/v1/projects/nope/goal', localEnv(), { github });
    expect(response.status).toBe(404);
  });
});

describe('GET …/goal on the console tracker', () => {
  it('reads D1 items with their keys and asks', async () => {
    const project = await seedTrackerProject();
    const asked = await seedItem(project, {
      kind: 'feature',
      title: 'Asked',
      status: 'blocked',
      labels: ['needs:owner'],
    });
    await seedAsk(asked.path);
    await seedItem(project, { kind: 'feature', title: 'Silent', labels: ['needs:owner'] });
    const response = await send('GET', `/api/v1/projects/${project.slug}/goal`);
    expect(response.status).toBe(200);
    const goal = (await response.json()) as GoalDto;
    expect(isGoalDto(goal)).toBe(true);
    expect(goal.inTheWay.owner.items.map(({ key, url }) => [key, url])).toEqual([
      [asked.key, null],
      [expect.stringMatching(/-2$/u), null],
    ]);
    expect(goal.discrepancies.items.map(({ rule, item }) => [rule, item?.title])).toEqual([
      ['owner-no-question', 'Silent'],
    ]);
  });

  it('reads epics and blockers from the item links (slice 3)', async () => {
    const project = await seedTrackerProject();
    const epic = await seedItem(project, { kind: 'feature', title: 'Checkout' });
    const done = await seedItem(project, { kind: 'feature', title: 'Cart' });
    const task = await seedItem(project, { kind: 'feature', title: 'Pay by card' });
    const blocker = await seedItem(project, { kind: 'chore', title: 'Provider account' });
    // `epic` joins the builtin labels with the plugin's next label seed; until then the owner adds it.
    await send('POST', `/api/v1/projects/${project.slug}/labels`, { name: 'epic', color: '3e4b9e' });
    const flagged = await seedItem(project, { kind: 'feature', title: 'Unlinked', labels: ['epic'] });
    for (const child of [done, task]) {
      await send('PUT', `${child.path}/links/parent/${epic.key}`);
    }
    await send('PUT', `${task.path}/links/blocked-by/${blocker.key}`);
    expect((await send('PATCH', done.path, { status: 'done' }, { ifMatch: '"1"' })).status).toBe(200);

    const goal = (await (await send('GET', `/api/v1/projects/${project.slug}/goal`)).json()) as GoalDto;
    expect(goal.sources.blockers).toBe('ok');
    expect(goal.epics.complete).toBe(true);
    expect(goal.epics.items.map(({ key, done: shipped, total }) => [key, shipped, total])).toEqual(
      expect.arrayContaining([
        [epic.key, 1, 2],
        [flagged.key, 0, 0],
      ]),
    );
    expect(goal.inTheWay.dependency).toMatchObject({
      count: 1,
      complete: true,
      items: [{ key: task.key, blocker: { key: blocker.key, title: 'Provider account', url: null } }],
    });
    expect(goal.discrepancies.items.map(({ rule, item }) => [rule, item?.key])).toEqual([
      ['epic-unlinked', flagged.key],
    ]);
  });
});
