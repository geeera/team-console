import type { OverviewDto, OverviewProjectReadDto } from '@shared/contracts';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import { localEnv, stubGitHub, type StubGitHub } from '../testing/github-kit';
import { runnerOf, startRun } from '../testing/orchestration-kit';
import { seedTrackerProject, send } from '../testing/tracker-kit';

// #1545 (S10 P1-1): a console-tracker project's overview row says what its board, Needs you and the Commands pane say,
// read from D1 alone. Console-tracker rows are append-only, so this file never resets the registry; each case seeds
// its own project and finds its row by slug.

const NOW = Date.parse('2026-10-01T12:00:00Z');

const githubOf = (stub: StubGitHub): ApiGitHub => new ApiGitHub({ fetch: stub.fetch, now: () => NOW });

/** No GitHub read is expected: any call fails the request it belongs to. */
const noGitHub = (): StubGitHub => stubGitHub(() => new Response('unexpected GitHub read', { status: 500 }));

async function rowOf(github: ApiGitHub, slug: string): Promise<OverviewProjectReadDto> {
  const response = await fetchApi('/api/v1/overview', localEnv(), { github });
  expect(response.status).toBe(200);
  const row = ((await response.json()) as OverviewDto).projects.find((project) => project.slug === slug);
  if (row?.kind !== 'read') {
    throw new Error(`expected a read row, got ${JSON.stringify(row)}`);
  }
  return row;
}

/** Sprint 01 in D1 with two work items, one of them done, and a question the counts leave out. */
async function trackerProject(): Promise<string> {
  const { slug } = await seedTrackerProject();
  const P = `/api/v1/projects/${slug}`;
  expect((await send('POST', `${P}/sprints`, { dueOn: '2027-03-01' })).status).toBe(201);
  for (const item of [
    { title: 'Shipped', kind: 'feature', status: 'in-progress', sprint: 1 },
    { title: 'Doing', kind: 'bug', status: 'in-progress', sprint: 1 },
    { title: 'Ask', kind: 'question', sprint: 1 },
  ]) {
    expect((await send('POST', `${P}/items`, item)).status).toBe(201);
  }
  const first = await send('GET', `${P}/items/1`);
  const done = await send(
    'PATCH',
    `${P}/items/1`,
    { status: 'done' },
    { ifMatch: first.headers.get('etag') ?? '' },
  );
  expect(done.status).toBe(200);
  return slug;
}

describe('GET /api/v1/overview on the console tracker (#1545)', () => {
  it('reads the board’s sprint, team_state and the run lock from D1, never GitHub', async () => {
    const slug = await trackerProject();
    const stub = noGitHub();

    expect(await rowOf(githubOf(stub), slug)).toEqual({
      kind: 'read',
      slug,
      name: slug,
      // Unpaused, but no run is on and no runner may serve it: the card words that instead of «at work».
      team: 'running',
      consoleTeam: { activity: 'idle', runnerAvailability: 'none' },
      sprint: { number: 1, title: 'Sprint 01', dueOn: '2027-03-01', planned: 2, shipped: 1 },
      // The proposed question waits for the owner, as Needs you lists it.
      needsYou: [3],
      // The tracker's inbox, the one Needs you reads, so both screens agree on setup (P2-1).
      setup: false,
      setupUrl: null,
      snooze: { snoozed: false },
      goal: null,
    });
    expect(stub.calls).toEqual([]);
  });

  it('says working while a console run is on, and paused once the owner pauses', async () => {
    const slug = await trackerProject();
    await runnerOf(slug);
    expect((await startRun(slug)).status).toBe(201);
    const github = githubOf(noGitHub());

    const working = await rowOf(github, slug);
    expect(working.team).toBe('running');
    expect(working.consoleTeam?.activity).toBe('working');

    expect((await send('POST', `/api/v1/projects/${slug}/team/pause`, {})).ok).toBe(true);
    expect((await rowOf(github, slug)).team).toBe('paused');
  });
});
