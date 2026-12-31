import { env } from 'cloudflare:test';
import {
  isChatMessageDto,
  isChatPageDto,
  isChatSendDto,
  isChatUnansweredDto,
  type ChatMessageDto,
  type ChatMessageReadDto,
  type ChatPageDto,
  type ChatSendDto,
  type ChatUnansweredDto,
} from '@shared/contracts';
import { AttachmentsRepo } from '@worker/db';
import {
  P,
  call,
  claimJobOf,
  claimNextJobOf,
  clientKeyOf,
  filesOff,
  pngOf,
  resetFileCounters,
  seedFileOwner,
  uploadFile,
  type FileRequest,
} from '../testing/attachment-kit';
import { cancelJob, cancelJobsInFlight, sendAsJob } from '../testing/runner-kit';
import {
  seedAccountProject,
  seedMembership,
  seedSession,
  seedUser,
  type SessionUser,
} from '../testing/session-kit';
import { slugOf } from '../testing/tracker-kit';

// #1555 (ADR 0016 decision 5, threat model F2/F3): files on a chat message, through the whole app — the link in the
// message's own batch, who reads them, the replay, and that a file never makes or confirms a command.

const chat = (slug: string, body: unknown, options: FileRequest): Promise<Response> =>
  call('POST', `${P}/${slug}/chat`, body, options);

async function sent(slug: string, body: Record<string, unknown>, options: FileRequest): Promise<ChatSendDto> {
  const response = await chat(slug, { clientKey: clientKeyOf(), ...body }, options);
  expect(response.status).toBe(201);
  const dto: unknown = await response.json();
  expect(isChatSendDto(dto)).toBe(true);
  return dto as ChatSendDto;
}

async function thread(slug: string, options: FileRequest): Promise<readonly ChatMessageDto[]> {
  const response = await call('GET', `${P}/${slug}/chat`, undefined, options);
  expect(response.status).toBe(200);
  const dto: unknown = await response.json();
  expect(isChatPageDto(dto)).toBe(true);
  return (dto as ChatPageDto).messages;
}

const idsOf = (message: ChatMessageDto | undefined): readonly string[] =>
  (message?.attachments ?? []).map((file) => file.id);

async function expectRefused(response: Response, status: number, slug: string): Promise<void> {
  expect({ status: response.status, slug: await slugOf(response) }).toEqual({ status, slug });
}

/** What a refused send must leave: no message, no `chat` job. */
async function expectNothingStored(slug: string): Promise<void> {
  const row = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM chat_messages WHERE project_slug = ?1) AS messages,
       (SELECT count(*) FROM jobs WHERE project_slug = ?1) AS jobs`,
  )
    .bind(slug)
    .first();
  expect(row).toEqual({ messages: 0, jobs: 0 });
}

async function memberOf(owner: SessionUser, role: 'owner' | 'member'): Promise<Pick<SessionUser, 'cookie'>> {
  const userId = await seedUser(role);
  await seedMembership(owner.account.id, userId, role);
  return { cookie: await seedSession(userId) };
}

beforeEach(async () => {
  await resetFileCounters();
  await cancelJobsInFlight();
});

describe('POST …/chat with files', () => {
  it('links them to the message in the order they were attached, for the owner and a member', async () => {
    const { owner, slug } = await seedFileOwner();
    const first = await uploadFile(slug, pngOf(), { as: owner, name: 'before.png' });
    const second = await uploadFile(slug, pngOf(), { as: owner, name: 'after.png' });
    const dto = await sent(
      slug,
      { body: 'The button moved', attachments: [second.id, first.id] },
      { as: owner },
    );
    expect(dto.message.body).toBe('The button moved');
    expect(idsOf(dto.message)).toEqual([second.id, first.id]);
    expect(dto.status).toMatchObject({ wake: 'queued', pending: 1 });
    await sent(slug, { body: 'And no file here' }, { as: owner });
    for (const as of [owner, await memberOf(owner, 'member')]) {
      const [plain, withFiles] = await thread(slug, { as });
      expect(plain).not.toHaveProperty('attachments');
      expect(idsOf(withFiles)).toEqual([second.id, first.id]);
    }
    const audit = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'chat.sent' AND details LIKE ?1`,
    )
      .bind(`%${dto.message.id}%`)
      .first<{ details: string }>();
    expect(audit?.details).toContain(first.id);
    expect(audit?.details).not.toContain('before.png');
  });

  it('takes files without words, and stores the constant body', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const dto = await sent(slug, { body: ' ', attachments: [file.id] }, { as: owner });
    expect(dto.message.body).toBe('[files]');
    expect(idsOf(dto.message)).toEqual([file.id]);
  });

  it('answers a repeat with the first message, and refuses the same key with other files', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const other = await uploadFile(slug, pngOf(), { as: owner });
    const clientKey = clientKeyOf();
    const send = (attachments?: string[]) =>
      chat(
        slug,
        { body: 'see', clientKey, ...(attachments === undefined ? {} : { attachments }) },
        { as: owner },
      );
    const first = (await (await send([file.id])).json()) as ChatSendDto;
    const again = await send([file.id]);
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotent-Replayed')).toBe('true');
    const replay = (await again.json()) as ChatSendDto;
    expect(replay.message).toEqual(first.message);
    for (const attachments of [undefined, [other.id], [file.id, other.id]]) {
      await expectRefused(await send(attachments), 422, 'chat-key-reused');
    }
    expect(await thread(slug, { as: owner })).toHaveLength(1);
  });

  it('stores one message for two sends of one key at once', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const body = { body: 'see', clientKey: clientKeyOf(), attachments: [file.id] };
    // Neither send sees the other's row before its own batch.
    const find = vi.spyOn(AttachmentsRepo.prototype, 'linkability');
    let open: () => void = () => undefined;
    const both = new Promise<void>((resolve) => {
      open = resolve;
    });
    let waiting = 0;
    find.mockImplementation(async (_slug, ids) => {
      waiting += 1;
      if (waiting === 2) {
        open();
      }
      await both;
      return ids.map((id) => ({ id, readable: true, linkable: true }));
    });
    let answers: Response[];
    try {
      answers = await Promise.all([chat(slug, body, { as: owner }), chat(slug, body, { as: owner })]);
    } finally {
      find.mockRestore();
    }
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 201]);
    const [one, two] = (await Promise.all(answers.map((answer) => answer.json()))) as ChatSendDto[];
    expect(one?.message).toEqual(two?.message);
    expect(await thread(slug, { as: owner })).toHaveLength(1);
  });

  it('refuses a file of another project, another owner’s unsent one and a deleted one, storing nothing', async () => {
    const { owner, slug } = await seedFileOwner();
    const elsewhere = await seedAccountProject(owner.account, { tracker: 'console' });
    const foreign = await uploadFile(elsewhere.slug, pngOf(), { as: owner });
    const second = await memberOf(owner, 'owner');
    const unsent = await uploadFile(slug, pngOf(), { as: second });
    const deleted = await uploadFile(slug, pngOf(), { as: owner });
    expect(
      (await call('DELETE', `${P}/${slug}/attachments/${deleted.id}`, undefined, { as: owner })).status,
    ).toBeLessThan(300);
    for (const id of [foreign.id, unsent.id, deleted.id]) {
      await expectRefused(
        await chat(slug, { body: 'see', clientKey: clientKeyOf(), attachments: [id] }, { as: owner }),
        404,
        'attachment-not-found',
      );
    }
    await expectNothingStored(slug);
  });

  it('stores nothing when a file is deleted between the check and the write', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    await call('DELETE', `${P}/${slug}/attachments/${file.id}`, undefined, { as: owner });
    const check = vi
      .spyOn(AttachmentsRepo.prototype, 'linkability')
      .mockResolvedValue([{ id: file.id, readable: true, linkable: true }]);
    try {
      await expectRefused(
        await chat(slug, { body: 'see', clientKey: clientKeyOf(), attachments: [file.id] }, { as: owner }),
        409,
        'attachment-not-linkable',
      );
    } finally {
      check.mockRestore();
    }
    await expectNothingStored(slug);
  });

  it('never takes a word with a file for a command: it goes to the PM as a message', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const dto = await sent(slug, { body: 'пауза', attachments: [file.id] }, { as: owner });
    expect(dto).not.toHaveProperty('action');
    expect(dto).not.toHaveProperty('commandRefused');
    expect(dto.status.pausedBy).toBeNull();
    // The same word alone is the command.
    expect((await sent(slug, { body: 'пауза' }, { as: owner })).status.pausedBy).not.toBeNull();
  });

  it('refuses files beside a confirmation before anything is stored', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    await expectRefused(
      await chat(
        slug,
        {
          body: 'да',
          clientKey: clientKeyOf(),
          confirms: '01M6YSNJ0000000000000ACT01',
          attachments: [file.id],
        },
        { as: owner },
      ),
      422,
      'chat-invalid',
    );
    await expectNothingStored(slug);
  });

  it('answers attachments-off where files are off, and the thread reads as before', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const off = { as: owner, bindings: filesOff() };
    await expectRefused(
      await chat(slug, { body: 'see', clientKey: clientKeyOf(), attachments: [file.id] }, off),
      503,
      'attachments-off',
    );
    await expectNothingStored(slug);
    await sent(slug, { body: 'words only' }, off);
    expect(await thread(slug, off)).toHaveLength(1);
  });
});

describe('the files of a message, read', () => {
  it('reach the chat job with its unanswered messages, a video with its frames', async () => {
    const { owner, slug } = await seedFileOwner();
    const mp4 = new Uint8Array(64);
    mp4.set([0, 0, 0, 0x20, ...new TextEncoder().encode('ftypisom'), 0, 0, 2, 0]);
    const video = await uploadFile(slug, mp4, { as: owner, name: 'clip.mp4' });
    const frame = await uploadFile(slug, pngOf(), { as: owner, parentId: video.id, frameMs: 1500 });
    await sent(slug, { body: 'It jumps', attachments: [video.id] }, { as: owner });
    const job = await claimNextJobOf(owner, slug);
    const response = await sendAsJob(job.runner, job.jobToken, 'GET', `${P}/${slug}/chat/unanswered`);
    expect(response.status).toBe(200);
    const dto: unknown = await response.json();
    expect(isChatUnansweredDto(dto)).toBe(true);
    const [message] = (dto as ChatUnansweredDto).messages;
    expect(message?.attachments).toMatchObject([
      { id: video.id, kind: 'video', frames: [{ id: frame.id, frameMs: 1500 }] },
    ]);
  });

  it('are read with one message by its id, and never through another project or account', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const { message } = await sent(slug, { body: 'see', attachments: [file.id] }, { as: owner });
    const elsewhere = await seedAccountProject(owner.account, { tracker: 'console' });
    const away = await sent(elsewhere.slug, { body: 'other project' }, { as: owner });
    await cancelJob(away.status.job?.id ?? '')();
    const one = (project: string, id: string) => `${P}/${project}/chat/messages/${id}`;

    const job = await claimNextJobOf(owner, slug);
    for (const response of [
      await sendAsJob(job.runner, job.jobToken, 'GET', one(slug, message.id)),
      await call('GET', one(slug, message.id), undefined, { as: owner }),
      await call('GET', one(slug, message.id), undefined, { as: await memberOf(owner, 'member') }),
    ]) {
      expect(response.status).toBe(200);
      const dto = (await response.json()) as ChatMessageReadDto;
      expect(isChatMessageDto(dto.message)).toBe(true);
      expect(dto.message).toMatchObject({ id: message.id, body: 'see', attachments: [{ id: file.id }] });
    }
    for (const id of [away.message.id, clientKeyOf(), 'x']) {
      await expectRefused(
        await sendAsJob(job.runner, job.jobToken, 'GET', one(slug, id)),
        404,
        'chat-message-not-found',
      );
    }
    await expectRefused(
      await sendAsJob(job.runner, job.jobToken, 'GET', one(elsewhere.slug, away.message.id)),
      404,
      'project-not-found',
    );
    const stranger = await seedFileOwner();
    await expectRefused(
      await call('GET', one(slug, message.id), undefined, { as: stranger.owner }),
      404,
      'project-not-found',
    );
  });

  it('stay hidden from a PM job that is not the chat', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    const { status } = await sent(slug, { body: 'see', attachments: [file.id] }, { as: owner });
    await cancelJob(status.job?.id ?? '')();
    const digest = await claimJobOf(owner, slug, 'digest');
    const response = await sendAsJob(digest.runner, digest.jobToken, 'GET', `${P}/${slug}/chat`);
    expect(response.status).toBe(200);
    const [message] = ((await response.json()) as ChatPageDto).messages;
    expect(message?.body).toBe('see');
    expect(message).not.toHaveProperty('attachments');
  });

  it('stay in the thread, marked, after the owner deletes them', async () => {
    const { owner, slug } = await seedFileOwner();
    const file = await uploadFile(slug, pngOf(), { as: owner });
    await sent(slug, { body: 'see', attachments: [file.id] }, { as: owner });
    await call('DELETE', `${P}/${slug}/attachments/${file.id}`, undefined, { as: owner });
    const [message] = await thread(slug, { as: owner });
    expect(message?.attachments).toMatchObject([{ id: file.id, state: 'deleted', deletedReason: 'owner' }]);
  });
});
