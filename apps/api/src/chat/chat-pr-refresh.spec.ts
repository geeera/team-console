import { env } from 'cloudflare:test';
import { TrackerProjectsRepo } from '@worker/db';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryReadCache, type ReadCache } from '@worker/github';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import { localEnv } from '../testing/github-kit';
import { cancelJobsInFlight } from '../testing/runner-kit';
import { CHAT_PR_REFRESH_BUDGET } from './chat-pr-refresh';
import { newKey } from '../testing/tracker-kit';

// #1553: the owner's message that queues the PM's turn refreshes the open pull requests in the background, through
// the existing sync on the mock GitHub, so `GET …/prs` shows a new head's CI; a failure never fails the send.

const MOCK = localEnv({ GITHUB_MOCK: 'true' });
/** The mock's id of `geeera/team-console`. */
const MOCK_REPO_ID = 900001;

async function seedProject(slug: string, keyPrefix: string, repo: string, repoId: number): Promise<string> {
  await env.DB.prepare(
    `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, repo_id, installation_id)
     VALUES (?1, ?2, ?1, 0, '2026-11-01T00:00:00Z', ?3, 1)`,
  )
    .bind(slug, repo, repoId)
    .run();
  await new TrackerProjectsRepo(env.DB).switchTracker(slug, {
    tracker: 'console',
    keyPrefix,
    nextItemNumber: 1,
    at: '2026-11-01T00:00:00.000Z',
  });
  return slug;
}

let own: string;
let foreign: string;

beforeAll(async () => {
  own = await seedProject('refresh', 'RFA', 'geeera/team-console', MOCK_REPO_ID);
  // A repository the mock does not know: the sync's first read fails before anything is written.
  foreign = await seedProject('refreshtwo', 'RFB', 'geeera/no-such-repository', 777);
});

beforeEach(async () => {
  await cancelJobsInFlight();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM pull_requests'),
    // Each case starts with no live PM turn, so its send queues one.
    env.DB.prepare(
      `UPDATE jobs SET state = 'cancelled', finished_at = ?1, token_hash = NULL, lease_until = NULL
       WHERE kind = 'chat' AND state = 'queued'`,
    ).bind(new Date().toISOString()),
    env.DB.prepare('UPDATE projects SET installation_id = 1, cache_epoch = cache_epoch + 1'),
  ]);
});

const say = (slug: string, body = 'Как дела с CI?', github = new ApiGitHub()) =>
  fetchApi(`/api/v1/projects/${slug}/chat`, MOCK, {
    method: 'POST',
    github,
    headers: { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body, clientKey: newKey().slice(0, 60) }),
  });

async function rowsOf(slug: string): Promise<{ number: number; ci_state: string | null }[]> {
  const result = await env.DB.prepare(
    'SELECT number, ci_state FROM pull_requests WHERE project_slug = ?1 ORDER BY number',
  )
    .bind(slug)
    .all<{ number: number; ci_state: string | null }>();
  return result.results;
}

describe('the pull request refresh on a chat send', () => {
  it('reads the open pull requests and their CI when the message queues the PM', async () => {
    expect((await say(own)).status).toBe(201);
    const rows = await rowsOf(own);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.find((row) => row.number === 45)?.ci_state).toBe('success');
  });

  it('reads nothing when the message does not queue a turn (one is already live)', async () => {
    expect((await say(own)).status).toBe(201);
    await env.DB.prepare('DELETE FROM pull_requests').run();
    expect((await say(own, 'И ещё вопрос')).status).toBe(201);
    expect(await rowsOf(own)).toEqual([]);
  });

  it('reads nothing for a project without a registered installation', async () => {
    await env.DB.prepare('UPDATE projects SET installation_id = NULL WHERE slug = ?1').bind(own).run();
    expect((await say(own)).status).toBe(201);
    expect(await rowsOf(own)).toEqual([]);
  });

  it('never fails the send when the sync fails, writing nothing', async () => {
    expect((await say(foreign)).status).toBe(201);
    expect(await rowsOf(foreign)).toEqual([]);
  });

  it('never answers an owner’s full sync with its own smaller read (its own cache key)', async () => {
    const keys: string[] = [];
    const inner = new MemoryReadCache();
    const readCache: ReadCache = {
      getOrFill: (key, ttlSeconds, fill) => {
        keys.push(key);
        return inner.getOrFill(key, ttlSeconds, fill);
      },
    };
    const github = new ApiGitHub({ readCache });
    expect((await say(own, 'Как дела с CI?', github)).status).toBe(201);
    const full = await fetchApi(`/api/v1/projects/${own}/prs?fresh=1`, MOCK, { github });
    expect(full.status).toBe(200);
    const syncs = keys.filter((key) => key.includes('pull-requests-sync'));
    expect(syncs).toHaveLength(2);
    expect(new Set(syncs).size).toBe(2);
    expect(syncs[0]).toContain(`pull-requests-sync-${String(CHAT_PR_REFRESH_BUDGET)}`);
  });
});
