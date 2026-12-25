import { env } from 'cloudflare:test';
import type { PullRequestSummaryDto } from '@shared/contracts';
import { ApiGitHub } from '../github';
import { json, stubGitHub, type GitHubCall, type StubGitHub } from '../testing/github-kit';
import { jobActor, seedTrackerProject, send, slugOf } from '../testing/tracker-kit';
import {
  seedAccountProject,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
} from '../testing/session-kit';
import { forTheOwnerOf } from './pr-summary';

// #1556 slice 2: the author's text for the owner, read live from GitHub by repository id, cleaned and capped. The
// extraction and cleaning cases live with `@shared/plain-text`; these pin what the route reads and answers, and who.

const P = '/api/v1/projects';
const NUMBER = 12;
const REPOSITORY = /^\/repos\/([^/]+)\/([^/]+)$/;
const PULL = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/;

interface World {
  /** The pull request's body; `null` as GitHub sends an empty one; absent: no such pull request. */
  readonly body?: string | null;
  /** The id GitHub answers for the repository, instead of the registered one. */
  readonly repositoryId?: number;
  /** The pull request read answers this status instead. */
  readonly pullStatus?: number;
}

function gitHubOf(world: World): { readonly github: ApiGitHub; readonly stub: StubGitHub } {
  const stub = stubGitHub(async (call: GitHubCall) => {
    const repository = REPOSITORY.exec(call.url.pathname);
    if (repository !== null) {
      const fullName = `${repository[1] ?? ''}/${repository[2] ?? ''}`;
      const row = await env.DB.prepare('SELECT repo_id FROM projects WHERE repo = ?1')
        .bind(fullName)
        .first<{ repo_id: number | null }>();
      return json(200, {
        id: world.repositoryId ?? row?.repo_id ?? 0,
        full_name: fullName,
        default_branch: 'dev',
        private: true,
      });
    }
    const pull = PULL.exec(call.url.pathname);
    if (pull === null || world.body === undefined) {
      return json(404, { message: 'Not Found' });
    }
    if (world.pullStatus !== undefined) {
      return json(world.pullStatus, { message: 'Server Error' });
    }
    const number = Number(pull[3]);
    return json(200, {
      id: 70_000 + number,
      number,
      title: 'Board opens once',
      body: world.body,
      state: 'open',
      draft: false,
      head: {
        ref: 'feature/1-x',
        sha: 'a'.repeat(40),
        repo: { id: 1, full_name: `${pull[1] ?? ''}/${pull[2] ?? ''}` },
      },
      base: { ref: 'dev' },
      user: { login: 'team-console-team' },
      labels: [],
      mergeable: true,
      merged_at: null,
      updated_at: '2026-12-25T10:00:00Z',
      html_url: `https://github.com/${pull[1] ?? ''}/${pull[2] ?? ''}/pull/${String(number)}`,
    });
  });
  return { github: new ApiGitHub({ fetch: stub.fetch }), stub };
}

const BODY = [
  '## Summary',
  'Loads the board once.',
  '',
  '## For the owner',
  'The board opens faster; the list no longer flickers.',
  '',
  '## Test plan',
  '- e2e',
].join('\n');

async function read(world: World, path?: (slug: string) => string) {
  const project = await seedTrackerProject();
  const { github, stub } = gitHubOf(world);
  const response = await send(
    'GET',
    (path ?? ((slug) => `${P}/${slug}/prs/${String(NUMBER)}/summary`))(project.slug),
    undefined,
    {
      github,
    },
  );
  return { response, stub, slug: project.slug };
}

describe('GET …/prs/:number/summary', () => {
  it('answers the section for the owner of the live body, uncached', async () => {
    const { response, stub } = await read({ body: BODY });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const dto = (await response.json()) as PullRequestSummaryDto;
    expect(dto).toEqual({
      number: NUMBER,
      text: 'The board opens faster; the list no longer flickers.',
      truncated: false,
    });
    const reads = stub.reads().filter((call) => PULL.test(call.url.pathname));
    expect(reads.map((call) => call.url.pathname)).toEqual([expect.stringMatching(/\/pulls\/12$/)]);
  });

  it('answers text null for a body without the section, an empty section and an empty body', async () => {
    for (const body of [
      '## Summary\nOnly this.',
      '## For the owner\n\n<!-- in plain words -->\n## Next',
      null,
    ]) {
      const { response } = await read({ body });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ number: NUMBER, text: null, truncated: false });
    }
  });

  it('cleans and caps the text, and says it was cut', async () => {
    const { response } = await read({ body: `## For the owner\n\u202Ex${'y'.repeat(5000)}` });
    const dto = (await response.json()) as PullRequestSummaryDto;
    expect(dto.truncated).toBe(true);
    expect(Array.from(dto.text ?? '')).toHaveLength(1000);
    expect(dto.text?.startsWith('xy')).toBe(true);
    expect(dto.text?.endsWith('…')).toBe(true);
  });

  it('keeps markup as characters, for the console to show as text', async () => {
    const text =
      '<script>alert(1)</script> [x](javascript:alert(1)) ![i](https://e.test/i.png) https://e.test';
    const { response } = await read({ body: `## For the owner\n${text}` });
    expect(((await response.json()) as PullRequestSummaryDto).text).toBe(text);
  });

  it('answers 404 for a pull request GitHub does not have', async () => {
    const { response } = await read({});
    expect(response.status).toBe(404);
    expect(await slugOf(response)).toBe('pull-request-not-found');
  });

  it('refuses a repository whose name now answers another id, before the body is read', async () => {
    const { response, stub } = await read({ body: BODY, repositoryId: 1 });
    expect(response.status).toBe(409);
    expect(await slugOf(response)).toBe('vcs-repository-changed');
    expect(stub.reads().some((call) => PULL.test(call.url.pathname))).toBe(false);
  });

  it('answers a failed GitHub read as a problem, never as a missing section', async () => {
    const { response } = await read({ body: BODY, pullStatus: 500 });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await slugOf(response)).not.toBeNull();
  });

  it('answers 400 for a path that names no number, before any GitHub read', async () => {
    const { response, stub } = await read({ body: BODY }, (slug) => `${P}/${slug}/prs/x/summary`);
    expect(response.status).toBe(400);
    expect(stub.reads()).toHaveLength(0);
  });

  it('refuses every job, an orchestrator and a reviewer included: the text never reaches a model', async () => {
    const project = await seedTrackerProject();
    for (const role of ['orchestrator', 'reviewer', 'dev']) {
      const { github, stub } = gitHubOf({ body: BODY });
      const response = await send('GET', `${P}/${project.slug}/prs/${String(NUMBER)}/summary`, undefined, {
        github,
        job: jobActor(role),
      });
      expect(response.status).toBe(403);
      expect(stub.reads()).toHaveLength(0);
    }
  });

  it('answers the account’s owner and member alike, and another account 404 as a missing project', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account, { repoId: 880_001 });
    const memberId = await seedUser('member');
    await seedMembership(owner.account.id, memberId, 'member');
    const member = { cookie: await seedSession(memberId) };
    const stranger = await seedSessionUser('owner');
    const path = `${P}/${slug}/prs/${String(NUMBER)}/summary`;

    for (const user of [owner, member]) {
      const response = await sendAsSession(user, 'GET', path, undefined, {
        github: gitHubOf({ body: BODY }).github,
      });
      expect(response.status).toBe(200);
      expect(((await response.json()) as PullRequestSummaryDto).text).toContain('flickers');
    }
    const { github, stub } = gitHubOf({ body: BODY });
    const refused = await sendAsSession(stranger, 'GET', path, undefined, { github });
    expect(refused.status).toBe(404);
    expect(await slugOf(refused)).toBe('project-not-found');
    expect(stub.reads()).toHaveLength(0);
  });
});

describe('forTheOwnerOf', () => {
  it('takes the first section for the owner and leaves the rest of the body', () => {
    expect(forTheOwnerOf('## For the owner\nFirst\n## For the owner\nSecond')).toEqual({
      text: 'First',
      truncated: false,
    });
    expect(forTheOwnerOf('')).toEqual({ text: null, truncated: false });
  });

  const FOOTER = '🤖 Generated with [Claude Code](https://claude.com/claude-code)';

  it('leaves out the tool attribution that ends a pull request body, and what follows it', () => {
    const own = 'Видимых изменений нет.\nКонсоль учитывает заключение, только если его не меняли.';
    for (const ending of [
      `\n\n${FOOTER}\n`,
      `\r\n\r\n${FOOTER}`,
      `\n${FOOTER}\n\nhttps://claude.ai/code/session_1`,
    ]) {
      expect(forTheOwnerOf(`## For the owner\n${own}${ending}`)).toEqual({ text: own, truncated: false });
    }
  });

  it('is empty when the attribution is all the section holds', () => {
    expect(forTheOwnerOf(`## For the owner\n\n${FOOTER}`)).toEqual({ text: null, truncated: false });
  });

  it('keeps the author’s own robot, and the words inside a sentence', () => {
    const own = '🤖 теперь отвечает быстрее.\nВ тексте есть «🤖 Generated with» как цитата.';
    expect(forTheOwnerOf(`## For the owner\n${own}`).text).toBe(own);
  });
});
