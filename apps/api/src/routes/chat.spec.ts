import { env } from 'cloudflare:test';
import {
  CHAT_REPLIES_PER_JOB,
  CHAT_SENDS_PER_MINUTE,
  OWNER_ACCOUNT_ID,
  isChatMessageDto,
  isChatPageDto,
  isChatSendDto,
  isChatStatusDto,
  isChatUnansweredDto,
  type ChatPageDto,
  type ChatSendDto,
  type ChatStatusDto,
  type ClaimResponse,
} from '@shared/contracts';
import { JobsRepo } from '@worker/db';
import {
  cancelJobsInFlight,
  enrolRunner,
  inOneRateWindow,
  sendAsJob,
  sendAsRunner,
  type TestRunner,
} from '../testing/runner-kit';
import {
  jobActor,
  newKey,
  seedGitHubProject,
  seedTrackerProject,
  send,
  slugOf,
} from '../testing/tracker-kit';

// #17 (ADR 0011): the PM chat on local D1 through the whole app — the owner's send and its wake, the replay, the
// status, the `chat` job's reply and every refusal of it. Who reaches each row at all is tracker-matrix.spec.ts.

const P = '/api/v1/projects';

const sendMessage = (slug: string, body: string, clientKey = newKey()) =>
  send('POST', `${P}/${slug}/chat`, { body, clientKey });

async function sent(slug: string, body = 'What is left in the sprint?'): Promise<ChatSendDto> {
  const response = await sendMessage(slug, body);
  expect(response.status).toBe(201);
  const dto: unknown = await response.json();
  expect(isChatSendDto(dto)).toBe(true);
  return dto as ChatSendDto;
}

async function status(slug: string): Promise<ChatStatusDto> {
  const response = await send('GET', `${P}/${slug}/chat/status`);
  expect(response.status).toBe(200);
  const dto: unknown = await response.json();
  expect(isChatStatusDto(dto)).toBe(true);
  return dto as ChatStatusDto;
}

async function chatJobsOf(
  slug: string,
): Promise<{ id: string; state: string; priority: number; payload: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, state, priority, payload FROM jobs WHERE project_slug = ?1 AND kind = 'chat' ORDER BY id`,
  )
    .bind(slug)
    .all<{ id: string; state: string; priority: number; payload: string }>();
  return results;
}

/** The project's queued `chat` job, claimed by a runner that serves this project alone. */
async function claimChat(slug: string): Promise<{ runner: TestRunner; jobId: string; jobToken: string }> {
  const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [slug] });
  const response = await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {});
  expect(response.status).toBe(200);
  const claim = (await response.json()) as ClaimResponse;
  expect(claim.job.kind).toBe('chat');
  return { runner, jobId: claim.job.id, jobToken: claim.jobToken };
}

beforeEach(async () => {
  // D1 is shared by the file's cases and the account's entitled concurrency counts them all (#746).
  await cancelJobsInFlight();
});

describe('POST …/chat', () => {
  it('stores the owner message and queues one chat job with no text in its payload', async () => {
    const slug = await seedGitHubProject();
    const dto = await sent(slug, 'Secret plan: ship on Friday');
    expect(dto.message).toMatchObject({
      authorKind: 'owner',
      jobId: null,
      body: 'Secret plan: ship on Friday',
    });
    expect(dto.status).toMatchObject({ wake: 'queued', pending: 1, latestMessageId: dto.message.id });
    const jobs = await chatJobsOf(slug);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.priority).toBe(2);
    expect(jobs[0]?.payload).not.toContain('Secret');
    const { results } = await env.DB.prepare(
      `SELECT kind, details FROM audit_events WHERE kind IN ('chat.sent', 'job.dispatched') AND details LIKE ?1`,
    )
      .bind(`%${slug}%`)
      .all<{ kind: string; details: string }>();
    expect(results.map((row) => row.kind).sort()).toEqual(['chat.sent', 'job.dispatched']);
    expect(JSON.stringify(results)).not.toContain('Secret');
  });

  it('answers 201 and keeps the message when the wake throws (#1263); the status asks for a Retry', async () => {
    const slug = await seedGitHubProject();
    const enqueue = vi.spyOn(JobsRepo.prototype, 'enqueue').mockRejectedValue(new Error('D1_ERROR: busy'));
    let dto: ChatSendDto;
    try {
      dto = await sent(slug, 'Still there?');
    } finally {
      enqueue.mockRestore();
    }
    expect(dto.message.body).toBe('Still there?');
    expect(dto.status.pending).toBe(1);
    expect(await chatJobsOf(slug)).toEqual([]);
    const woken = await send('POST', `${P}/${slug}/chat/wake`, {});
    expect(woken.status).toBe(200);
    expect(await chatJobsOf(slug)).toHaveLength(1);
  });

  it('reuses the live chat job for a second message', async () => {
    const slug = await seedGitHubProject();
    await sent(slug, 'one');
    const second = await sent(slug, 'two');
    expect(second.status).toMatchObject({ wake: 'queued', pending: 2 });
    expect(await chatJobsOf(slug)).toHaveLength(1);
  });

  it('answers a repeated client key with the first message and writes nothing more', async () => {
    const slug = await seedGitHubProject();
    const key = newKey();
    const first = await sendMessage(slug, 'hello', key);
    expect(first.status).toBe(201);
    const again = await sendMessage(slug, 'hello', key);
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotent-Replayed')).toBe('true');
    expect(((await again.json()) as ChatSendDto).message.id).toBe(
      ((await first.json()) as ChatSendDto).message.id,
    );
    const other = await sendMessage(slug, 'something else', key);
    expect(other.status).toBe(422);
    expect(await slugOf(other)).toBe('chat-key-reused');
  });

  it.each([
    ['a blank body', { body: '   ', clientKey: 'k-12345678' }, 'body'],
    ['a forged author', { body: 'hi', clientKey: 'k-12345678', authorKind: 'pm' }, 'authorKind'],
    ['no client key', { body: 'hi' }, 'clientKey'],
  ])('refuses %s with 422 chat-invalid', async (_name, body, field) => {
    const slug = await seedGitHubProject();
    const response = await send('POST', `${P}/${slug}/chat`, body);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('chat-invalid');
    expect(await response.json()).toMatchObject({ field });
    expect(await chatJobsOf(slug)).toEqual([]);
  });

  it(`limits sends to ${String(CHAT_SENDS_PER_MINUTE)} a minute per project, with Retry-After`, async () => {
    // A minute boundary between the seed and the send would start a fresh window (#959).
    const { slug, response } = await inOneRateWindow(async () => {
      const seeded = await seedGitHubProject();
      const window = String(Math.floor(Date.now() / 60_000) * 60);
      await env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, ?3)`)
        .bind(`chat-send:60:${seeded}`, window, CHAT_SENDS_PER_MINUTE)
        .run();
      return { slug: seeded, response: await sendMessage(seeded, 'one more') };
    });
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toMatch(/^[0-9]+$/);
    expect((await send('GET', `${P}/${slug}/chat`)).status).toBe(200);
  });
});

describe('GET …/chat', () => {
  it('pages the thread newest first and reads the tail after an id', async () => {
    const slug = await seedGitHubProject();
    const ids: string[] = [];
    for (const body of ['a', 'b', 'c']) {
      ids.push((await sent(slug, body)).message.id);
    }
    const page = (await (await send('GET', `${P}/${slug}/chat?limit=2`)).json()) as ChatPageDto;
    expect(isChatPageDto(page)).toBe(true);
    expect(page.messages.map((m) => m.body)).toEqual(['c', 'b']);
    expect(page.nextCursor).toBe(ids[1]);
    const older = (await (
      await send('GET', `${P}/${slug}/chat?before=${ids[1] ?? ''}`)
    ).json()) as ChatPageDto;
    expect(older).toEqual({
      messages: [expect.objectContaining({ body: 'a' })],
      nextCursor: null,
      notices: [],
    });
    const tail = (await (await send('GET', `${P}/${slug}/chat?after=${ids[0] ?? ''}`)).json()) as ChatPageDto;
    expect(tail.messages.map((m) => m.body)).toEqual(['b', 'c']);
  });

  it.each([
    '?before=x',
    '?limit=0',
    '?limit=101',
    '?before=01M6YSNJ00000000000000000A&after=01M6YSNJ00000000000000000A',
  ])('answers %s with 400 query-invalid', async (query) => {
    const slug = await seedGitHubProject();
    const response = await send('GET', `${P}/${slug}/chat${query}`);
    expect(response.status).toBe(400);
    expect(await slugOf(response)).toBe('query-invalid');
  });
});

describe('POST …/chat/replies', () => {
  it('stores the chat job’s reply, answers the waiting messages and leaves the status running', async () => {
    const slug = await seedGitHubProject();
    await sent(slug, 'first');
    const { runner, jobId, jobToken } = await claimChat(slug);
    const unanswered = await sendAsJob(runner, jobToken, 'GET', `${P}/${slug}/chat/unanswered`);
    expect(unanswered.status).toBe(200);
    const list: unknown = await unanswered.json();
    expect(isChatUnansweredDto(list)).toBe(true);
    expect(list).toMatchObject({ messages: [{ body: 'first' }], lastReplyId: null });
    const reply = await sendAsJob(runner, jobToken, 'POST', `${P}/${slug}/chat/replies`, {
      body: 'Two items left: **TC-12**.',
      clientKey: `${jobId}:1`,
    });
    expect(reply.status).toBe(201);
    const dto: unknown = await reply.json();
    expect(isChatMessageDto(dto)).toBe(true);
    expect(dto).toMatchObject({ authorKind: 'pm', jobId });
    const audit = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'chat.replied' AND target = ?1`,
    )
      .bind((dto as { id: string }).id)
      .first<{ details: string }>();
    expect(JSON.parse(audit?.details ?? '{}')).toEqual({
      message: (dto as { id: string }).id,
      slug,
      job: jobId,
    });
    expect(await status(slug)).toMatchObject({ wake: 'running', pending: 0, job: { id: jobId } });
  });

  it(`stops a job at ${String(CHAT_REPLIES_PER_JOB)} replies with 409 chat-reply-cap`, async () => {
    const slug = await seedGitHubProject();
    await sent(slug);
    const { runner, jobId, jobToken } = await claimChat(slug);
    for (let n = 1; n <= CHAT_REPLIES_PER_JOB; n += 1) {
      const response = await sendAsJob(runner, jobToken, 'POST', `${P}/${slug}/chat/replies`, {
        body: `reply ${String(n)}`,
        clientKey: `${jobId}:${String(n)}`,
      });
      expect(response.status).toBe(201);
    }
    const extra = await sendAsJob(runner, jobToken, 'POST', `${P}/${slug}/chat/replies`, {
      body: 'one too many',
      clientKey: `${jobId}:99`,
    });
    expect(extra.status).toBe(409);
    expect(await slugOf(extra)).toBe('chat-reply-cap');
  });

  it('refuses a secret in a reply with 422 body-secret, never echoing it', async () => {
    const slug = await seedGitHubProject();
    await sent(slug);
    const { runner, jobId, jobToken } = await claimChat(slug);
    const token = ['ghp', '_', 'a'.repeat(36)].join('');
    const response = await sendAsJob(runner, jobToken, 'POST', `${P}/${slug}/chat/replies`, {
      body: `the key is ${token}`,
      clientKey: `${jobId}:1`,
    });
    expect(response.status).toBe(422);
    const text = await response.text();
    expect(text).toContain('body-secret');
    expect(text).not.toContain(token);
  });

  it('refuses the owner and a `pm` stand-in job of another kind', async () => {
    const slug = await seedGitHubProject();
    const owner = await send('POST', `${P}/${slug}/chat/replies`, { body: 'x', clientKey: 'k-12345678' });
    expect(owner.status).toBe(403);
    expect(await slugOf(owner)).toBe('chat-reply-role');
    // The local stand-in names a job id that is no `chat` job of the project.
    const standIn = await send(
      'POST',
      `${P}/${slug}/chat/replies`,
      { body: 'x', clientKey: 'k-12345678' },
      { job: jobActor('pm', '01M6YSNJ0000000000000NOJOB') },
    );
    expect(standIn.status).toBe(409);
    expect(await slugOf(standIn)).toBe('chat-job-kind');
  });
});

describe('the wake status and POST …/chat/wake', () => {
  it('reads idle on a new project and refuses a wake with nothing pending', async () => {
    const slug = await seedGitHubProject();
    expect(await status(slug)).toMatchObject({ wake: 'idle', pending: 0, job: null, latestMessageId: null });
    const response = await send('POST', `${P}/${slug}/chat/wake`, {});
    expect(response.status).toBe(409);
    expect(await slugOf(response)).toBe('chat-nothing-pending');
  });

  it('reads failed after the chat job fails, and a wake queues a new one', async () => {
    const slug = await seedGitHubProject();
    await sent(slug);
    const { runner, jobId, jobToken } = await claimChat(slug);
    const finish = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, {
      result: 'failed',
      summary: 'the skill is missing',
      metrics: { reason: 'console-blocked' },
    });
    expect(finish.status).toBe(200);
    expect(jobToken).not.toBe('');
    expect(await status(slug)).toMatchObject({
      wake: 'failed',
      failure: 'console-blocked',
      pending: 1,
      job: { id: jobId, state: 'failed' },
    });
    const woken = await send('POST', `${P}/${slug}/chat/wake`, {});
    expect(woken.status).toBe(200);
    expect(await woken.json()).toMatchObject({ wake: 'queued' });
    expect(await chatJobsOf(slug)).toHaveLength(2);
  });

  it('says why the runner refused, and what stopped the team after three failures (#1612)', async () => {
    const slug = await seedGitHubProject();
    await sent(slug);
    for (const reason of ['some-crash', 'some-crash', 'credential-missing']) {
      const { runner, jobId } = await claimChat(slug);
      await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, {
        result: 'failed',
        summary: 'refused',
        metrics: { reason },
      });
      const known = reason === 'credential-missing';
      expect(await status(slug)).toMatchObject({
        wake: 'failed',
        failure: known ? reason : null,
        pausedBy: known ? 'system:failure-streak' : null,
        refusedOn: known ? 'mac' : null,
        pauseCause: known ? { kind: 'chat', failure: reason, refusedOn: 'mac' } : null,
      });
      if (!known) {
        expect((await send('POST', `${P}/${slug}/chat/wake`, {})).status).toBe(200);
      }
    }
  });

  it('starts the same message again after a refusal, says it again, and leaves the streak alone (#1612)', async () => {
    const slug = await seedGitHubProject();
    await sent(slug);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const { runner, jobId } = await claimChat(slug);
      await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, {
        result: 'failed',
        summary: 'refused',
        metrics: { reason: 'repository-changed' },
      });
      expect(await status(slug)).toMatchObject({
        wake: 'failed',
        failure: 'repository-changed',
        pending: 1,
        pausedBy: null,
      });
      expect((await send('POST', `${P}/${slug}/chat/wake`, {})).status).toBe(200);
    }
  });

  it('reads stale after a job finished without answering, and a live job is not woken twice', async () => {
    const slug = await seedGitHubProject();
    await sent(slug);
    const { runner, jobId } = await claimChat(slug);
    const finish = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, {
      result: 'finished',
      summary: 'nothing to say',
    });
    expect(finish.status).toBe(200);
    expect((await status(slug)).wake).toBe('stale');
    expect((await (await send('POST', `${P}/${slug}/chat/wake`, {})).json()) as ChatStatusDto).toMatchObject({
      wake: 'queued',
    });
    expect((await (await send('POST', `${P}/${slug}/chat/wake`, {})).json()) as ChatStatusDto).toMatchObject({
      wake: 'queued',
    });
    expect(await chatJobsOf(slug)).toHaveLength(2);
  });
});

describe('the finish re-wake (slice 4)', () => {
  const finish = (runner: TestRunner, jobId: string, result: 'finished' | 'failed') =>
    sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, { result, summary: 'done' });

  async function requesterOf(jobId: string): Promise<string | null> {
    const row = await env.DB.prepare(`SELECT requested_by FROM jobs WHERE id = ?1`)
      .bind(jobId)
      .first<{ requested_by: string }>();
    return row?.requested_by ?? null;
  }

  it('queues the next PM turn for a message sent while the job ran, audited as the console', async () => {
    const slug = await seedGitHubProject();
    await sent(slug, 'first');
    const { runner, jobId, jobToken } = await claimChat(slug);
    const reply = await sendAsJob(runner, jobToken, 'POST', `${P}/${slug}/chat/replies`, {
      body: 'On it.',
      clientKey: `${jobId}:1`,
    });
    expect(reply.status).toBe(201);
    // The owner writes again while the job still runs: the live job answers the send.
    expect((await sent(slug, 'and one more thing')).status.wake).toBe('running');
    expect((await finish(runner, jobId, 'finished')).status).toBe(200);
    const jobs = await chatJobsOf(slug);
    expect(jobs).toHaveLength(2);
    const next = jobs[1];
    expect(next?.state).toBe('queued');
    expect(await requesterOf(next?.id ?? '')).toBe('system:chat');
    const audit = await env.DB.prepare(
      `SELECT actor_kind, details FROM audit_events WHERE kind = 'chat.woken' AND target = ?1`,
    )
      .bind(next?.id ?? '')
      .first<{ actor_kind: string; details: string }>();
    expect(audit?.actor_kind).toBe('system');
    expect(JSON.parse(audit?.details ?? '{}')).toMatchObject({ cause: 'finish', after: jobId });
  });

  it('does not re-wake after a failed job', async () => {
    const slug = await seedGitHubProject();
    await sent(slug, 'first');
    const { runner, jobId } = await claimChat(slug);
    await sent(slug, 'second');
    expect((await finish(runner, jobId, 'failed')).status).toBe(200);
    expect(await chatJobsOf(slug)).toHaveLength(1);
    expect((await status(slug)).wake).toBe('failed');
  });

  it('does not re-wake when the job saw every waiting message and chose not to answer', async () => {
    const slug = await seedGitHubProject();
    await sent(slug, 'first');
    const { runner, jobId } = await claimChat(slug);
    expect((await finish(runner, jobId, 'finished')).status).toBe(200);
    expect(await chatJobsOf(slug)).toHaveLength(1);
    expect((await status(slug)).wake).toBe('stale');
  });
});

describe('a stalled chat job', () => {
  it('reads stalled after the stall time with a runner ready, and a wake replaces the job', async () => {
    const slug = await seedGitHubProject();
    // A chat job queued 11 minutes ago (created_at is fixed at insert), then the owner's message it should answer.
    const stuckId = '01M6YSNJ0000000000000STK01';
    await env.DB.prepare(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, dedupe_key, priority, created_at)
       VALUES (?1, ?2, ?3, 'chat', 'pm', 'owner', ?4, 2, ?5)`,
    )
      .bind(stuckId, OWNER_ACCOUNT_ID, slug, `${slug}:chat`, new Date(Date.now() - 11 * 60_000).toISOString())
      .run();
    await sent(slug);
    // A runner of the project that has been seen just now: ready, yet it never claimed the job.
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [slug] });
    expect((await sendAsRunner(runner, 'GET', '/api/v1/runner/self')).status).toBe(200);
    expect(await status(slug)).toMatchObject({
      wake: 'stalled',
      runnerAvailability: 'ready',
      job: { id: stuckId },
    });
    const woken = await send('POST', `${P}/${slug}/chat/wake`, {});
    expect(woken.status).toBe(200);
    expect(await woken.json()).toMatchObject({ wake: 'queued' });
    const jobs = await chatJobsOf(slug);
    expect(jobs.map((row) => [row.id === stuckId, row.state])).toEqual([
      [true, 'cancelled'],
      [false, 'queued'],
    ]);
  });
});

describe('#1553: the chat on a project still on GitHub Issues', () => {
  async function unansweredOf(slug: string): Promise<unknown> {
    const { runner, jobToken } = await claimChat(slug);
    const response = await sendAsJob(runner, jobToken, 'GET', `${P}/${slug}/chat/unanswered`);
    expect(response.status).toBe(200);
    const dto: unknown = await response.json();
    expect(isChatUnansweredDto(dto)).toBe(true);
    return dto;
  }

  async function storedOwnerMessages(slug: string): Promise<readonly unknown[]> {
    const response = await send('GET', `${P}/${slug}/chat`);
    expect(response.status).toBe(200);
    return ((await response.json()) as ChatPageDto).messages;
  }

  it('tells the PM where the tasks live: github on a GitHub project', async () => {
    const slug = await seedGitHubProject();
    await sent(slug, 'first');
    expect(await unansweredOf(slug)).toMatchObject({ tracker: 'github', messages: [{ body: 'first' }] });
  });

  it('tells the PM where the tasks live: console on a console-tracker project', async () => {
    const { slug } = await seedTrackerProject();
    await sent(slug, 'first');
    expect(await unansweredOf(slug)).toMatchObject({ tracker: 'console', messages: [{ body: 'first' }] });
  });

  it('takes a lone decision word on a GitHub project as a message, with no card to ask for, and wakes the PM', async () => {
    const slug = await seedGitHubProject();
    const dto = await sent(slug, 'одобряю');
    expect(dto).not.toHaveProperty('commandRefused');
    expect(dto.message.body).toBe('одобряю');
    expect(dto.status.wake).toBe('queued');
    expect(await chatJobsOf(slug)).toHaveLength(1);
    // Neither read derives a refusal from the stored word.
    expect(await storedOwnerMessages(slug)).toEqual([
      expect.not.objectContaining({ commandRefused: expect.anything() }),
    ]);
    const unanswered = (await unansweredOf(slug)) as { messages: readonly unknown[] };
    expect(unanswered.messages).toEqual([expect.not.objectContaining({ commandRefused: expect.anything() })]);
  });

  it('answers a lone decision word on a console-tracker project with decision-needs-card, and still wakes the PM', async () => {
    const { slug } = await seedTrackerProject();
    const dto = await sent(slug, 'одобряю');
    expect(dto.commandRefused).toEqual({ kind: 'decision.approve', reason: 'decision-needs-card' });
    expect(await chatJobsOf(slug)).toHaveLength(1);
    expect(await storedOwnerMessages(slug)).toEqual([
      expect.not.objectContaining({ commandRefused: expect.anything() }),
    ]);
  });
});
