import { env } from 'cloudflare:test';
import {
  ATTACHMENT_ACCOUNT_MAX_BYTES,
  ATTACHMENT_BYTES_PER_HOUR,
  ATTACHMENT_FRAMES_MAX,
  ATTACHMENT_UPLOADS_PER_HOUR,
  OWNER_ACCOUNT_ID,
} from '@shared/contracts';
import { newUlid } from '@worker/core';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { seedGitHubProject, seedTrackerItem, seedTrackerProject } from '../../testing/tracker-kit';
import {
  AttachmentsRepo,
  attachmentObjectKeyOf,
  isAttachmentLinkRefusal,
  type AttachmentBudget,
  type AttachmentLinker,
  type AttachmentViewer,
  type NewAttachment,
  hourlyRetryAtOf,
  ulidFloorOf,
} from './attachments.repo';

// #1555 (ADR 0016, threat model F1–F3, F11, F17, F20): the reader and link rules, every limit judged inside its write,
// the purge outbox and the account's deletion, against the migrated schema in workerd.

const repo = new AttachmentsRepo(env.DB);
const NOW = '2026-11-04T10:00:00.000Z';
/** A link older than every retention period at the dates the expiry specs sweep. */
const LONG_AGO = '2025-12-01T00:00:00.000Z';
const DAY = '2026-11-04';
const OWNER = '01M6YSNJ00000000000000WNR1';
const OTHER_OWNER = '01M6YSNJ00000000000000WNR2';
const BIG_BUDGET: AttachmentBudget = { day: DAY, environmentMax: 1000, accountMax: 500 };
const ENVIRONMENT_MAX = 3_000_000_000;
const JWK = JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'x'.repeat(43) });

let counter = 0;
const ulid = (tag: string): string => {
  counter += 1;
  return `01M6YSNJ0000000000${tag}${String(counter).padStart(6, '0')}`.slice(0, 26);
};

/** A ULID of `at`'s millisecond, as the routes make them: the Cron's passes walk ids in time order. */
const timedUlid = (tag: string, at: string): string => {
  counter += 1;
  return `${ulidFloorOf(new Date(at)).slice(0, 10)}00000000${tag}${String(counter).padStart(6, '0')}`.slice(
    0,
    26,
  );
};

const person = (userId: string | null): AttachmentViewer => ({ kind: 'person', userId });
const owner = (userId: string | null): AttachmentLinker => ({ kind: 'owner', userId });

async function seedAccount(): Promise<string> {
  const id = ulid('AC');
  await env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, ?2, 'A', ?3)`)
    .bind(id, `att-${String(counter)}`, NOW)
    .run();
  return id;
}

async function seedProjectOf(accountId: string): Promise<string> {
  const slug = `ap${String(++counter)}`;
  await env.DB.prepare(
    `INSERT INTO projects (slug, repo, display_name, cache_epoch, added_at, account_id) VALUES (?1, ?2, ?1, 0, ?3, ?4)`,
  )
    .bind(slug, `acme/${slug}`, NOW, accountId)
    .run();
  return slug;
}

function newFile(slug: string, input: Partial<NewAttachment> = {}): NewAttachment {
  return {
    id: timedUlid('AT', input.at ?? NOW),
    accountId: OWNER_ACCOUNT_ID,
    projectSlug: slug,
    uploaderUserId: OWNER,
    name: 'shot.png',
    sizeBytes: 1000,
    clientKey: `client-key-${String(++counter).padStart(4, '0')}`,
    parentId: null,
    frameMs: null,
    at: NOW,
    ...input,
  };
}

/** A file reserved, its upload named and (unless `uploading`) made ready as `kind`. */
async function seedFile(
  slug: string,
  input: Partial<NewAttachment> = {},
  options: { kind?: 'image' | 'video'; uploading?: boolean } = {},
): Promise<string> {
  const file = newFile(slug, input);
  expect(await repo.reserve(file, BIG_BUDGET, ENVIRONMENT_MAX)).toEqual({ kind: 'reserved' });
  await repo.setUploadId(file.id, `upload-${file.id}`);
  if (options.uploading !== true) {
    const kind = options.kind ?? 'image';
    await repo.markReady(file.id, kind === 'video' ? 'video/mp4' : 'image/png', kind, NOW);
  }
  return file.id;
}

/** A row stored directly (ready, created long ago), to fill a quota without the hourly limits. */
async function seedStored(
  slug: string,
  accountId: string,
  sizeBytes: number,
  createdAt = '2026-10-01T00:00:00.000Z',
) {
  const id = timedUlid('ST', createdAt);
  await env.DB.prepare(
    `INSERT INTO attachments (id, account_id, project_slug, uploader_user_id, name, size_bytes, media_type, kind, state,
       client_key, created_at, ready_at)
     VALUES (?1, ?2, ?3, ?4, 'f', ?5, 'image/png', 'image', 'ready', ?6, ?7, ?7)`,
  )
    .bind(id, accountId, slug, OWNER, sizeBytes, `stored-${id}`, createdAt)
    .run();
  return id;
}

async function linkToItem(
  slug: string,
  itemId: number,
  ids: string[],
  linker: AttachmentLinker = owner(OWNER),
  at: string = NOW,
) {
  await env.DB.batch(
    repo.linkStatements(slug, ids, { column: 'item_id', sql: '?', params: [itemId] }, linker, at),
  );
}

async function seedRunner(accountId: string, isolation = 'user'): Promise<string> {
  const id = ulid('RN');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, allowed_projects, version, enrolled_at)
     VALUES (?1, ?2, 'r', ?3, '{"local":true,"maxConcurrency":1}', ?4, '[]', '0.1.0', ?5)`,
  )
    .bind(id, accountId, JWK, isolation, NOW)
    .run();
  return id;
}

async function seedJob(
  slug: string,
  options: { kind?: string; role?: string; state?: string; runnerId?: string; accountId?: string } = {},
): Promise<string> {
  const id = ulid('JB');
  const state = options.state ?? 'running';
  const live = state === 'claimed' || state === 'running';
  const accountId = options.accountId ?? OWNER_ACCOUNT_ID;
  const runnerId = options.runnerId ?? (live ? await seedRunner(accountId) : null);
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, runner_id, lease_until, token_hash, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 'owner', ?6, ?7, ?8, ?9, ?10)`,
  )
    .bind(
      id,
      accountId,
      slug,
      options.kind ?? 'slot-dev',
      options.role ?? 'dev',
      state,
      runnerId,
      live ? '2026-11-04T11:00:00.000Z' : null,
      live
        ? id
            .toLowerCase()
            .replace(/[^0-9a-f]/g, 'a')
            .padEnd(64, '0')
            .slice(0, 64)
        : null,
      NOW,
    )
    .run();
  return id;
}

async function seedChatMessage(slug: string, accountId = OWNER_ACCOUNT_ID, at = NOW): Promise<string> {
  const id = timedUlid('CM', at);
  await env.DB.prepare(
    `INSERT INTO chat_messages (id, account_id, project_slug, author_kind, body, created_at) VALUES (?1, ?2, ?3, 'owner', 'x', ?4)`,
  )
    .bind(id, accountId, slug, at)
    .run();
  return id;
}

async function seedComment(itemId: number): Promise<number> {
  const row = await env.DB.prepare(
    `INSERT INTO comments (item_id, kind, author_kind, author, body, created_at) VALUES (?1, 'comment', 'owner', 'owner', 'c', ?2) RETURNING id`,
  )
    .bind(itemId, NOW)
    .first<{ id: number }>();
  return row?.id ?? 0;
}

const purgesOf = async (id: string): Promise<{ upload_id: string | null; size_bytes: number }[]> =>
  (
    await env.DB.prepare(`SELECT upload_id, size_bytes FROM attachment_purges WHERE object_key = ?1`)
      .bind(attachmentObjectKeyOf(OWNER_ACCOUNT_ID, id))
      .all<{ upload_id: string | null; size_bytes: number }>()
  ).results;

const auditOf = (target: string): NewAuditEvent => ({
  accountId: OWNER_ACCOUNT_ID,
  at: NOW,
  actorKind: 'user',
  actor: OWNER,
  kind: 'attachment.deleted',
  target,
  details: { attachment: target },
});

const storedOf = async (accountId: string): Promise<number | null> =>
  (
    await env.DB.prepare(`SELECT bytes FROM attachment_account_bytes WHERE account_id = ?1`)
      .bind(accountId)
      .first<{ bytes: number }>()
  )?.bytes ?? null;

const usageOf = async (accountId: string): Promise<{ writes: number; reads: number } | null> =>
  env.DB.prepare(`SELECT writes, reads FROM attachment_usage WHERE day = ?1 AND account_id = ?2`)
    .bind(DAY, accountId)
    .first<{ writes: number; reads: number }>();

beforeEach(async () => {
  // The counters and the outbox are environment-wide: each case starts from none.
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM attachment_usage`),
    env.DB.prepare(`DELETE FROM attachment_job_usage`),
    env.DB.prepare(`DELETE FROM attachment_purges`),
    env.DB.prepare(`DELETE FROM attachment_links`),
    env.DB.prepare(`DELETE FROM attachments WHERE parent_id IS NOT NULL`),
    env.DB.prepare(`DELETE FROM attachments`),
    env.DB.prepare(`DELETE FROM attachment_purges`),
    env.DB.prepare(`DELETE FROM attachment_sweeps`),
  ]);
});

describe('reserve (decision 3: the size is reserved before the first byte)', () => {
  it('reserves a file and takes one write; the same client key answers the first row', async () => {
    const slug = await seedGitHubProject();
    const file = newFile(slug);
    expect(await repo.reserve(file, BIG_BUDGET, ENVIRONMENT_MAX)).toEqual({ kind: 'reserved' });
    expect(await usageOf(OWNER_ACCOUNT_ID)).toEqual({ writes: 1, reads: 0 });
    const again = await repo.reserve({ ...file, id: ulid('AT') }, BIG_BUDGET, ENVIRONMENT_MAX);
    expect(again).toMatchObject({ kind: 'replay', record: { id: file.id, state: 'uploading' } });
    expect(await usageOf(OWNER_ACCOUNT_ID), 'a replay takes nothing').toEqual({ writes: 1, reads: 0 });
  });

  it('refuses past the account cap, counting objects still waiting for deletion', async () => {
    const slug = await seedGitHubProject();
    for (let index = 0; index < 9; index += 1) {
      await seedStored(slug, OWNER_ACCOUNT_ID, 200_000_000);
    }
    const last = await seedStored(slug, OWNER_ACCOUNT_ID, 199_999_000);
    expect(await repo.usedBytes(OWNER_ACCOUNT_ID)).toBe(ATTACHMENT_ACCOUNT_MAX_BYTES - 1000);
    expect(await repo.reserve(newFile(slug, { sizeBytes: 1000 }), BIG_BUDGET, ENVIRONMENT_MAX)).toEqual({
      kind: 'reserved',
    });
    expect(await repo.reserve(newFile(slug, { sizeBytes: 1 }), BIG_BUDGET, ENVIRONMENT_MAX)).toEqual({
      kind: 'account-full',
      usedBytes: ATTACHMENT_ACCOUNT_MAX_BYTES,
      maxBytes: ATTACHMENT_ACCOUNT_MAX_BYTES,
    });
    // Deleting frees nothing until the Cron has deleted the object (F11).
    await repo.discard(last, 'owner', NOW);
    expect(await repo.usedBytes(OWNER_ACCOUNT_ID)).toBe(ATTACHMENT_ACCOUNT_MAX_BYTES);
    const [purge] = await repo.duePurges(10);
    await repo.purgeDone(purge?.id ?? 0);
    expect(await repo.reserve(newFile(slug, { sizeBytes: 1 }), BIG_BUDGET, ENVIRONMENT_MAX)).toEqual({
      kind: 'reserved',
    });
  });

  it('refuses past the environment cap, every account together', async () => {
    const slug = await seedGitHubProject();
    const otherAccount = await seedAccount();
    await seedStored(await seedProjectOf(otherAccount), otherAccount, 900);
    expect(await repo.reserve(newFile(slug, { sizeBytes: 100 }), BIG_BUDGET, 1000)).toEqual({
      kind: 'reserved',
    });
    expect(await repo.reserve(newFile(slug, { sizeBytes: 1 }), BIG_BUDGET, 1000)).toEqual({
      kind: 'environment-full',
      usedBytes: 1000,
      maxBytes: 1000,
    });
  });

  it('lets exactly one of two parallel creates take the last bytes of the account', async () => {
    const slug = await seedGitHubProject();
    for (let index = 0; index < 9; index += 1) {
      await seedStored(slug, OWNER_ACCOUNT_ID, 200_000_000);
    }
    await seedStored(slug, OWNER_ACCOUNT_ID, 100_000_000);
    const outcomes = await Promise.all([
      repo.reserve(newFile(slug, { sizeBytes: 60_000_000 }), BIG_BUDGET, ENVIRONMENT_MAX),
      repo.reserve(newFile(slug, { sizeBytes: 60_000_000 }), BIG_BUDGET, ENVIRONMENT_MAX),
    ]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['account-full', 'reserved']);
    expect(await repo.usedBytes(OWNER_ACCOUNT_ID)).toBe(1_960_000_000);
    expect(await usageOf(OWNER_ACCOUNT_ID), 'the refused one took no write').toEqual({ writes: 1, reads: 0 });
  });

  it('refuses the 121st upload of an hour and says when one frees', async () => {
    const slug = await seedGitHubProject();
    for (let index = 0; index < ATTACHMENT_UPLOADS_PER_HOUR; index += 1) {
      await seedStored(
        slug,
        OWNER_ACCOUNT_ID,
        1,
        index === 0 ? '2026-11-04T09:12:00.000Z' : '2026-11-04T09:30:00.000Z',
      );
    }
    expect(await repo.reserve(newFile(slug), BIG_BUDGET, ENVIRONMENT_MAX)).toEqual({
      kind: 'hourly',
      retryAt: '2026-11-04T10:12:00.000Z',
    });
  });

  it('refuses more than 1 GB of declared bytes in an hour, deleted files included', async () => {
    const slug = await seedGitHubProject();
    for (let index = 0; index < 5; index += 1) {
      const id = await seedStored(slug, OWNER_ACCOUNT_ID, 200_000_000, '2026-11-04T09:30:00.000Z');
      await repo.discard(id, 'owner', NOW);
    }
    expect(await repo.reserve(newFile(slug, { sizeBytes: 1 }), BIG_BUDGET, ENVIRONMENT_MAX)).toMatchObject({
      kind: 'hourly',
    });
    expect(ATTACHMENT_BYTES_PER_HOUR).toBe(1_000_000_000);
  });

  it('says when enough bytes have left the hour when the bytes refused it, not when the oldest upload leaves (#1577)', async () => {
    const slug = await seedGitHubProject();
    await seedStored(slug, OWNER_ACCOUNT_ID, 1, '2026-11-04T09:05:00.000Z');
    for (let index = 0; index < 4; index += 1) {
      await seedStored(slug, OWNER_ACCOUNT_ID, 200_000_000, '2026-11-04T09:20:00.000Z');
    }
    await seedStored(slug, OWNER_ACCOUNT_ID, 150_000_000, '2026-11-04T09:40:00.000Z');
    // 950,000,001 bytes this hour: 100 MB more fits once the 09:20 uploads leave, not the 09:05 byte.
    expect(
      await repo.reserve(newFile(slug, { sizeBytes: 100_000_000 }), BIG_BUDGET, ENVIRONMENT_MAX),
    ).toEqual({ kind: 'hourly', retryAt: '2026-11-04T10:20:00.000Z' });
  });

  describe('the daily write budget (decision 10)', () => {
    it('stops one account at its half while another account still writes', async () => {
      const slug = await seedGitHubProject();
      const otherAccount = await seedAccount();
      const otherSlug = await seedProjectOf(otherAccount);
      const budget: AttachmentBudget = { day: DAY, environmentMax: 4, accountMax: 2 };
      expect((await repo.reserve(newFile(slug), budget, ENVIRONMENT_MAX)).kind).toBe('reserved');
      expect((await repo.reserve(newFile(slug), budget, ENVIRONMENT_MAX)).kind).toBe('reserved');
      expect(await repo.reserve(newFile(slug), budget, ENVIRONMENT_MAX)).toEqual({ kind: 'budget' });
      expect(
        (await repo.reserve(newFile(otherSlug, { accountId: otherAccount }), budget, ENVIRONMENT_MAX)).kind,
      ).toBe('reserved');
      expect(await usageOf(OWNER_ACCOUNT_ID)).toEqual({ writes: 2, reads: 0 });
    });

    it('stops every account once the environment sum is reached', async () => {
      const slug = await seedGitHubProject();
      const otherAccount = await seedAccount();
      const otherSlug = await seedProjectOf(otherAccount);
      const budget: AttachmentBudget = { day: DAY, environmentMax: 3, accountMax: 2 };
      await repo.reserve(newFile(slug), budget, ENVIRONMENT_MAX);
      await repo.reserve(newFile(slug), budget, ENVIRONMENT_MAX);
      expect(
        (await repo.reserve(newFile(otherSlug, { accountId: otherAccount }), budget, ENVIRONMENT_MAX)).kind,
      ).toBe('reserved');
      expect(
        await repo.reserve(newFile(otherSlug, { accountId: otherAccount }), budget, ENVIRONMENT_MAX),
      ).toEqual({
        kind: 'budget',
      });
      expect(await env.DB.prepare(`SELECT count(*) AS n FROM attachments`).first<{ n: number }>()).toEqual({
        n: 3,
      });
    });

    it('starts again on the next UTC day', async () => {
      const slug = await seedGitHubProject();
      const budget: AttachmentBudget = { day: DAY, environmentMax: 2, accountMax: 1 };
      await repo.reserve(newFile(slug), budget, ENVIRONMENT_MAX);
      expect((await repo.reserve(newFile(slug), budget, ENVIRONMENT_MAX)).kind).toBe('budget');
      expect(
        (await repo.reserve(newFile(slug), { ...budget, day: '2026-11-05' }, ENVIRONMENT_MAX)).kind,
      ).toBe('reserved');
    });
  });

  describe('key frames', () => {
    it('take a ready video of the same uploader, at most twelve of them', async () => {
      const slug = await seedGitHubProject();
      const video = await seedFile(slug, {}, { kind: 'video' });
      for (let index = 0; index < ATTACHMENT_FRAMES_MAX; index += 1) {
        expect(
          (
            await repo.reserve(
              newFile(slug, { parentId: video, frameMs: index * 1000 }),
              BIG_BUDGET,
              ENVIRONMENT_MAX,
            )
          ).kind,
        ).toBe('reserved');
      }
      expect(
        await repo.reserve(newFile(slug, { parentId: video, frameMs: 99 }), BIG_BUDGET, ENVIRONMENT_MAX),
      ).toEqual({
        kind: 'frames',
      });
    });

    it.each([
      ['an image', { kind: 'image' as const }, OWNER],
      ['a video still uploading', { kind: 'video' as const, uploading: true }, OWNER],
      ['another owner’s video', { kind: 'video' as const }, OTHER_OWNER],
    ])('refuse %s as their video', async (_label, options, uploader) => {
      const slug = await seedGitHubProject();
      const parent = await seedFile(slug, { uploaderUserId: uploader }, options);
      expect(
        await repo.reserve(newFile(slug, { parentId: parent, frameMs: 0 }), BIG_BUDGET, ENVIRONMENT_MAX),
      ).toEqual({
        kind: 'parent',
      });
    });
  });
});

describe('takePart', () => {
  it('counts every part request against 2 × parts, repeats included', async () => {
    const slug = await seedGitHubProject();
    const id = await seedFile(slug, {}, { uploading: true });
    expect(await repo.takePart(slug, id, OWNER, 2, OWNER_ACCOUNT_ID, BIG_BUDGET)).toBe('taken');
    expect(await repo.takePart(slug, id, OWNER, 2, OWNER_ACCOUNT_ID, BIG_BUDGET)).toBe('taken');
    expect(await repo.takePart(slug, id, OWNER, 2, OWNER_ACCOUNT_ID, BIG_BUDGET)).toBe('parts-exhausted');
    expect(await usageOf(OWNER_ACCOUNT_ID)).toEqual({ writes: 3, reads: 0 });
  });

  it('is the uploader’s alone, and only while the upload is unfinished', async () => {
    const slug = await seedGitHubProject();
    const id = await seedFile(slug, {}, { uploading: true });
    expect(await repo.takePart(slug, id, OTHER_OWNER, 2, OWNER_ACCOUNT_ID, BIG_BUDGET)).toBe('not-found');
    expect(await repo.takePart(await seedGitHubProject(), id, OWNER, 2, OWNER_ACCOUNT_ID, BIG_BUDGET)).toBe(
      'not-found',
    );
    const ready = await seedFile(slug);
    expect(await repo.takePart(slug, ready, OWNER, 2, OWNER_ACCOUNT_ID, BIG_BUDGET)).toBe('not-found');
  });

  it('stops at the budget without counting the request', async () => {
    const slug = await seedGitHubProject();
    const id = await seedFile(slug, {}, { uploading: true });
    const budget: AttachmentBudget = { day: DAY, environmentMax: 2, accountMax: 1 };
    expect(await repo.takePart(slug, id, OWNER, 4, OWNER_ACCOUNT_ID, budget)).toBe('budget');
    expect((await repo.findOwn(slug, id, OWNER))?.partsReceived).toBe(0);
  });
});

describe('takeRead', () => {
  it('takes a person’s read off the account’s half, then refuses', async () => {
    const budget: AttachmentBudget = { day: DAY, environmentMax: 2, accountMax: 1 };
    expect(await repo.takeRead(OWNER_ACCOUNT_ID, budget, null)).toBe('taken');
    expect(await repo.takeRead(OWNER_ACCOUNT_ID, budget, null)).toBe('budget');
    expect(await usageOf(OWNER_ACCOUNT_ID)).toEqual({ writes: 0, reads: 1 });
  });

  it('counts a job’s requests and the size of each file it asked for, at both edges', async () => {
    const jobId = ulid('JB');
    const caps = { jobId, fileBytes: 40, requestsMax: 3, bytesMax: 100 };
    expect(await repo.takeRead(OWNER_ACCOUNT_ID, BIG_BUDGET, caps)).toBe('taken');
    expect(await repo.takeRead(OWNER_ACCOUNT_ID, BIG_BUDGET, caps)).toBe('taken');
    expect(await repo.takeRead(OWNER_ACCOUNT_ID, BIG_BUDGET, caps), '120 bytes would pass 100').toBe(
      'job-limit',
    );
    expect(await repo.takeRead(OWNER_ACCOUNT_ID, BIG_BUDGET, { ...caps, fileBytes: 20 })).toBe('taken');
    expect(
      await repo.takeRead(OWNER_ACCOUNT_ID, BIG_BUDGET, { ...caps, fileBytes: 0 }),
      'the fourth request',
    ).toBe('job-limit');
    expect(await usageOf(OWNER_ACCOUNT_ID)).toEqual({ writes: 0, reads: 3 });
  });

  it('tells the daily budget from the job’s own limit', async () => {
    const budget: AttachmentBudget = { day: DAY, environmentMax: 2, accountMax: 1 };
    const caps = { jobId: ulid('JB'), fileBytes: 1, requestsMax: 10, bytesMax: 100 };
    expect(await repo.takeRead(OWNER_ACCOUNT_ID, budget, caps)).toBe('taken');
    expect(await repo.takeRead(OWNER_ACCOUNT_ID, budget, caps)).toBe('budget');
    const row = await env.DB.prepare(`SELECT requests FROM attachment_job_usage WHERE job_id = ?1`)
      .bind(caps.jobId)
      .first<{ requests: number }>();
    expect(row?.requests, 'a refused request is not counted').toBe(1);
  });
});

describe('the reader rule (F1, F2)', () => {
  it('lets only the uploader see an unsent file; a sent one the project’s people', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const id = await seedFile(slug);
    expect(await repo.findReadable(slug, id, person(OWNER))).not.toBeNull();
    expect(await repo.findReadable(slug, id, person(OTHER_OWNER))).toBeNull();
    expect(
      await repo.findReadable(slug, id, person(null)),
      'the NULL of the Access owner is not a wildcard',
    ).toBeNull();
    await linkToItem(slug, itemId, [id]);
    expect(await repo.findReadable(slug, id, person(OTHER_OWNER))).not.toBeNull();
    expect(
      await repo.findReadable(await seedGitHubProject(), id, person(OWNER)),
      'another project',
    ).toBeNull();
  });

  it('keeps an unfinished upload its uploader’s, and a deleted file from everyone', async () => {
    const slug = await seedGitHubProject();
    const id = await seedFile(slug, { uploaderUserId: null }, { uploading: true });
    expect(await repo.findReadable(slug, id, person(null))).not.toBeNull();
    expect(await repo.findReadable(slug, id, person(OWNER))).toBeNull();
    await repo.discard(id, 'owner', NOW);
    expect(await repo.findReadable(slug, id, person(null))).toBeNull();
  });

  describe('for a job', () => {
    async function world() {
      const { slug } = await seedTrackerProject();
      const itemId = await seedTrackerItem(slug, 1);
      const onItem = await seedFile(slug);
      await linkToItem(slug, itemId, [onItem]);
      const onComment = await seedFile(slug);
      await env.DB.batch(
        repo.linkStatements(
          slug,
          [onComment],
          { column: 'comment_id', sql: '?', params: [await seedComment(itemId)] },
          owner(OWNER),
          NOW,
        ),
      );
      const onChat = await seedFile(slug);
      await env.DB.batch(
        repo.linkStatements(
          slug,
          [onChat],
          { column: 'chat_message_id', sql: '?', params: [await seedChatMessage(slug)] },
          owner(OWNER),
          NOW,
        ),
      );
      const unsent = await seedFile(slug);
      return { slug, onItem, onComment, onChat, unsent };
    }
    const reads = async (slug: string, id: string, jobId: string) =>
      (await repo.findReadable(slug, id, { kind: 'job', jobId })) !== null;

    it('reads item and comment files of its project, never an unsent one, chat files only as a chat job', async () => {
      const files = await world();
      const dev = await seedJob(files.slug);
      expect(await reads(files.slug, files.onItem, dev)).toBe(true);
      expect(await reads(files.slug, files.onComment, dev)).toBe(true);
      expect(await reads(files.slug, files.onChat, dev)).toBe(false);
      expect(await reads(files.slug, files.unsent, dev)).toBe(false);
      // The `pm` role is not the chat: a `pm` job that is not `chat` reads no chat file.
      const pm = await seedJob(files.slug, { kind: 'slot-pm', role: 'pm' });
      expect(await reads(files.slug, files.onChat, pm)).toBe(false);
      const chat = await seedJob(files.slug, { kind: 'chat', role: 'pm' });
      expect(await reads(files.slug, files.onChat, chat)).toBe(true);
    });

    it.each([
      ['a finished job', async (slug: string) => seedJob(slug, { state: 'finished' })],
      ['a queued job', async (slug: string) => seedJob(slug, { state: 'queued' })],
      ['a job of another project', async () => seedJob(await seedGitHubProject())],
      [
        'a job on a runner granted from another account',
        async (slug: string) => seedJob(slug, { runnerId: await seedRunner(await seedAccount()) }),
      ],
      [
        'a GitHub Actions job',
        async (slug: string) =>
          seedJob(slug, { runnerId: await seedRunner(OWNER_ACCOUNT_ID, 'actions-ephemeral') }),
      ],
    ])('reads nothing as %s', async (_label, jobOf) => {
      const files = await world();
      const jobId = await jobOf(files.slug);
      for (const id of [files.onItem, files.onComment, files.onChat]) {
        expect(await reads(files.slug, id, jobId)).toBe(false);
      }
    });

    it('reads a frame as its video', async () => {
      const { slug } = await seedTrackerProject();
      const itemId = await seedTrackerItem(slug, 1);
      const video = await seedFile(slug, {}, { kind: 'video' });
      const frame = await seedFile(slug, { parentId: video, frameMs: 500 });
      const dev = await seedJob(slug);
      expect(await reads(slug, frame, dev)).toBe(false);
      await linkToItem(slug, itemId, [video]);
      expect(await reads(slug, frame, dev)).toBe(true);
      expect(await repo.findReadable(slug, frame, person(OTHER_OWNER))).not.toBeNull();
    });
  });
});

describe('the link rule (F3)', () => {
  it('links an owner’s own unsent file, and leaves an existing link as it is', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const id = await seedFile(slug);
    await linkToItem(slug, itemId, [id]);
    await linkToItem(slug, itemId, [id]);
    expect(
      await env.DB.prepare(`SELECT count(*) AS n FROM attachment_links WHERE attachment_id = ?1`)
        .bind(id)
        .first(),
    ).toEqual({ n: 1 });
  });

  it.each([
    ['another owner’s unsent file', async (slug: string) => seedFile(slug, { uploaderUserId: OTHER_OWNER })],
    ['an unfinished upload', async (slug: string) => seedFile(slug, {}, { uploading: true })],
    [
      'a deleted file',
      async (slug: string) => {
        const id = await seedFile(slug);
        await repo.discard(id, 'owner', NOW);
        return id;
      },
    ],
    [
      'a frame',
      async (slug: string) =>
        seedFile(slug, { parentId: await seedFile(slug, {}, { kind: 'video' }), frameMs: 0 }),
    ],
    ['a file of another project', async () => seedFile(await seedGitHubProject())],
    ['an id that names nothing', async () => ulid('AT')],
  ])('refuses %s and rolls back the whole batch', async (_label, fileOf) => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const good = await seedFile(slug);
    const bad = await fileOf(slug);
    const marker = env.DB.prepare(
      `INSERT INTO attachment_usage (day, account_id, writes) VALUES ('2000-01-01', ?1, 7)`,
    ).bind(OWNER_ACCOUNT_ID);
    const error = await env.DB.batch([
      marker,
      ...repo.linkStatements(
        slug,
        [good, bad],
        { column: 'item_id', sql: '?', params: [itemId] },
        owner(OWNER),
        NOW,
      ),
    ]).then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(isAttachmentLinkRefusal(error)).toBe(true);
    expect(await env.DB.prepare(`SELECT count(*) AS n FROM attachment_links`).first()).toEqual({ n: 0 });
    expect(
      await env.DB.prepare(`SELECT count(*) AS n FROM attachment_usage WHERE day = '2000-01-01'`).first(),
    ).toEqual({ n: 0 });
  });

  it('lets an owner link a file another owner already sent in this project', async () => {
    const { slug } = await seedTrackerProject();
    const first = await seedTrackerItem(slug, 1);
    const second = await seedTrackerItem(slug, 2);
    const id = await seedFile(slug, { uploaderUserId: OTHER_OWNER });
    await linkToItem(slug, first, [id], owner(OTHER_OWNER));
    await linkToItem(slug, second, [id], owner(OWNER));
    expect(await repo.linkability(slug, [id], owner(OWNER))).toEqual([
      { id, readable: true, linkable: true },
    ]);
  });

  it('lets a pm job link only what it can already read', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const chatFile = await seedFile(slug);
    await env.DB.batch(
      repo.linkStatements(
        slug,
        [chatFile],
        { column: 'chat_message_id', sql: '?', params: [await seedChatMessage(slug)] },
        owner(OWNER),
        NOW,
      ),
    );
    const pm = await seedJob(slug, { kind: 'slot-pm', role: 'pm' });
    expect(await repo.linkability(slug, [chatFile], { kind: 'job', jobId: pm })).toEqual([
      { id: chatFile, readable: false, linkable: false },
    ]);
    const chat = await seedJob(slug, { kind: 'chat', role: 'pm' });
    await linkToItem(slug, itemId, [chatFile], { kind: 'job', jobId: chat });
    // Now on the item, every live job of the project reads it (threat model F2's residual).
    expect(await repo.findReadable(slug, chatFile, { kind: 'job', jobId: pm })).not.toBeNull();
  });
});

describe('the schema', () => {
  it('refuses a link to a target of another project, and keeps links unchanged', async () => {
    const { slug } = await seedTrackerProject();
    const other = await seedTrackerProject();
    const foreignItem = await seedTrackerItem(other.slug, 1);
    const id = await seedFile(slug);
    await expect(
      env.DB.prepare(`INSERT INTO attachment_links (attachment_id, item_id, created_at) VALUES (?1, ?2, ?3)`)
        .bind(id, foreignItem, NOW)
        .run(),
    ).rejects.toThrow(/ready file of the target/);
    const itemId = await seedTrackerItem(slug, 1);
    await linkToItem(slug, itemId, [id]);
    await expect(
      env.DB.prepare(`UPDATE attachment_links SET created_at = ?1`).bind(NOW).run(),
    ).rejects.toThrow(/never changed/);
  });

  it.each([
    ['the name', `UPDATE attachments SET name = 'x' WHERE id = ?1`, /keeps what it is/],
    ['the size', `UPDATE attachments SET size_bytes = 5 WHERE id = ?1`, /keeps what it is/],
    ['the uploader', `UPDATE attachments SET uploader_user_id = NULL WHERE id = ?1`, /keeps what it is/],
    [
      'the state back to uploading',
      `UPDATE attachments SET state = 'uploading' WHERE id = ?1`,
      /only ever deleted/,
    ],
    [
      'the type after the sniff',
      `UPDATE attachments SET media_type = 'text/plain', kind = 'text' WHERE id = ?1`,
      /only ever deleted/,
    ],
  ])('refuses a change of %s', async (_label, sql, message) => {
    const id = await seedFile(await seedGitHubProject());
    await expect(env.DB.prepare(sql).bind(id).run()).rejects.toThrow(message);
  });

  it('keeps a deleted file final, an upload named once, and a row never replaced', async () => {
    const slug = await seedGitHubProject();
    const id = await seedFile(slug, {}, { uploading: true });
    await expect(
      env.DB.prepare(`UPDATE attachments SET upload_id = 'other' WHERE id = ?1`).bind(id).run(),
    ).rejects.toThrow(/names its upload once/);
    await expect(
      env.DB.prepare(
        `INSERT OR REPLACE INTO attachments (id, account_id, project_slug, name, size_bytes, state, client_key, created_at)
         VALUES (?1, ?2, ?3, 'n', 1, 'uploading', 'replaced-1', ?4)`,
      )
        .bind(id, OWNER_ACCOUNT_ID, slug, NOW)
        .run(),
    ).rejects.toThrow(/never replaced/);
    await repo.discard(id, 'owner', NOW);
    await expect(
      env.DB.prepare(`UPDATE attachments SET deleted_reason = 'expired' WHERE id = ?1`).bind(id).run(),
    ).rejects.toThrow(/final/);
  });

  it.each([
    ['a slash', 'a/b.png'],
    ['a backslash', 'a\\b.png'],
    ['a line break', 'a\nb.png'],
  ])('refuses a name with %s', async (_label, name) => {
    const slug = await seedGitHubProject();
    await expect(
      env.DB.prepare(
        `INSERT INTO attachments (id, account_id, project_slug, name, size_bytes, state, client_key, created_at)
         VALUES (?1, ?2, ?3, ?4, 1, 'uploading', ?5, ?6)`,
      )
        .bind(
          ulid('AT'),
          OWNER_ACCOUNT_ID,
          slug,
          name,
          `client-key-${String(++counter).padStart(4, '0')}`,
          NOW,
        )
        .run(),
    ).rejects.toThrow(/CHECK/);
  });

  it('refuses a row in another account than its project’s', async () => {
    const slug = await seedGitHubProject();
    await expect(
      repo.reserve(newFile(slug, { accountId: await seedAccount() }), BIG_BUDGET, ENVIRONMENT_MAX),
    ).rejects.toThrow(/project's account/);
  });
});

describe('the purge outbox (decision 9)', () => {
  it('queues an unfinished upload with its upload id, a ready file by its key alone', async () => {
    const slug = await seedGitHubProject();
    const uploading = await seedFile(slug, {}, { uploading: true });
    const ready = await seedFile(slug);
    await repo.discard(uploading, 'abandoned', NOW);
    await repo.deleteByOwner(slug, ready, NOW, {
      accountId: OWNER_ACCOUNT_ID,
      at: NOW,
      actorKind: 'user',
      actor: OWNER,
      kind: 'attachment.deleted',
      target: ready,
      details: { attachment: ready },
    });
    expect(await purgesOf(uploading)).toEqual([{ upload_id: `upload-${uploading}`, size_bytes: 1000 }]);
    expect(await purgesOf(ready)).toEqual([{ upload_id: null, size_bytes: 1000 }]);
    expect(
      await repo.deleteByOwner(slug, ready, NOW, {
        accountId: OWNER_ACCOUNT_ID,
        at: NOW,
        actorKind: 'user',
        actor: OWNER,
        kind: 'attachment.deleted',
        target: ready,
      }),
      'a second delete moves nothing',
    ).toBe(false);
    expect(await purgesOf(ready)).toHaveLength(1);
  });

  it('deletes a video’s frames with it', async () => {
    const slug = await seedGitHubProject();
    const video = await seedFile(slug, {}, { kind: 'video' });
    const frame = await seedFile(slug, { parentId: video, frameMs: 0 });
    await repo.discard(video, 'owner', NOW);
    expect(await purgesOf(frame)).toHaveLength(1);
  });

  it('records failed attempts and empties on success', async () => {
    const slug = await seedGitHubProject();
    await repo.discard(await seedFile(slug), 'owner', NOW);
    const [due] = await repo.duePurges(10);
    expect(due?.attempts).toBe(0);
    expect(await repo.purgeFailed(due?.id ?? 0, NOW)).toBe(1);
    await repo.purgeDone(due?.id ?? 0);
    expect(await repo.duePurges(10)).toEqual([]);
  });
});

describe('an account’s deletion', () => {
  /**
   * T-6 deletes an account's projects in the same transaction (0018 keeps an account with projects), so the foreign
   * keys are deferred to its end, as a migration does. `chatFirst` runs 0053's deletion before the account's own,
   * as SQLite may order the `accounts_delete_*` triggers either way.
   */
  async function deleteAccount(accountId: string, slug: string, chatFirst: boolean): Promise<void> {
    await env.DB.batch([
      env.DB.prepare(`PRAGMA defer_foreign_keys = true`),
      ...(chatFirst
        ? [env.DB.prepare(`DELETE FROM chat_messages WHERE account_id = ?1`).bind(accountId)]
        : []),
      env.DB.prepare(`DELETE FROM projects WHERE slug = ?1`).bind(slug),
      env.DB.prepare(`DELETE FROM accounts WHERE id = ?1`).bind(accountId),
    ]);
  }

  it.each([
    ['its own trigger first', false],
    ['the chat’s deletion first', true],
  ])('works with links present and leaves a purge for every object (%s)', async (_label, chatFirst) => {
    const accountId = await seedAccount();
    const slug = await seedProjectOf(accountId);
    const sent = await seedFile(slug, { accountId });
    const video = await seedFile(slug, { accountId }, { kind: 'video' });
    const frame = await seedFile(slug, { accountId, parentId: video, frameMs: 0 });
    const uploading = await seedFile(slug, { accountId }, { uploading: true });
    const alreadyDeleted = await seedFile(slug, { accountId });
    await repo.discard(alreadyDeleted, 'owner', NOW);
    const message = await seedChatMessage(slug, accountId);
    await env.DB.batch(
      repo.linkStatements(
        slug,
        [sent, video],
        { column: 'chat_message_id', sql: '?', params: [message] },
        owner(OWNER),
        NOW,
      ),
    );
    await repo.takeRead(accountId, BIG_BUDGET, null);

    await deleteAccount(accountId, slug, chatFirst);

    const keys = (
      await env.DB.prepare(
        `SELECT object_key, upload_id FROM attachment_purges WHERE account_id = ?1 ORDER BY object_key`,
      )
        .bind(accountId)
        .all<{ object_key: string; upload_id: string | null }>()
    ).results;
    expect(keys).toEqual(
      [sent, video, frame, uploading, alreadyDeleted]
        .map((id) => ({
          object_key: attachmentObjectKeyOf(accountId, id),
          upload_id: id === uploading ? `upload-${id}` : null,
        }))
        .sort((a, b) => a.object_key.localeCompare(b.object_key)),
    );
    expect(
      await env.DB.prepare(`SELECT count(*) AS n FROM attachments WHERE account_id = ?1`)
        .bind(accountId)
        .first(),
    ).toEqual({ n: 0 });
    expect(await env.DB.prepare(`SELECT count(*) AS n FROM attachment_links`).first()).toEqual({ n: 0 });
    expect(await usageOf(accountId)).toBeNull();
    // The counter outlives the account while its objects wait in the outbox, then goes with the last purge.
    expect(await storedOf(accountId)).toBe(5000);
    const purges = await repo.duePurges(50);
    for (const purge of purges) {
      await repo.purgeDone(purge.id);
    }
    expect(await storedOf(accountId)).toBeNull();
  });
});

describe('attachment_account_bytes (#1577: stored bytes as one row per account, kept by 0071’s triggers)', () => {
  it('adds a file at its reservation and takes it off only when its purge leaves the outbox', async () => {
    const slug = await seedGitHubProject();
    const uploading = await seedFile(slug, { sizeBytes: 100 }, { uploading: true });
    const ready = await seedFile(slug, { sizeBytes: 200 });
    expect(await storedOf(OWNER_ACCOUNT_ID)).toBe(300);
    expect(await repo.usedBytes(OWNER_ACCOUNT_ID)).toBe(300);

    await repo.discard(uploading, 'abandoned', NOW);
    expect(await repo.deleteByOwner(slug, ready, NOW, auditOf(ready))).toBe(true);
    expect(await storedOf(OWNER_ACCOUNT_ID), 'objects waiting for deletion still count').toBe(300);

    const [first, second] = await repo.duePurges(10);
    expect(await repo.purgeFailed(first?.id ?? 0, NOW)).toBe(1);
    expect(await storedOf(OWNER_ACCOUNT_ID), 'a failing purge keeps counting while it retries').toBe(300);
    await repo.purgeDone(first?.id ?? 0);
    expect(await storedOf(OWNER_ACCOUNT_ID)).toBe(300 - (first?.objectKey.endsWith(uploading) ? 100 : 200));
    await repo.purgeDone(second?.id ?? 0);
    expect(await storedOf(OWNER_ACCOUNT_ID), 'back at zero, the row goes').toBeNull();
  });

  it('follows the Cron: an abandoned upload, an expired file and the frames of a deleted video', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    await seedFile(slug, { sizeBytes: 10 }, { uploading: true });
    const video = await seedFile(slug, { sizeBytes: 20 }, { kind: 'video' });
    await seedFile(slug, { sizeBytes: 30, parentId: video, frameMs: 0 });
    await linkToItem(slug, itemId, [video], owner(OWNER), LONG_AGO);
    await env.DB.prepare(
      `UPDATE items SET status = 'done', closed_at = '2026-01-01T00:00:00.000Z', closed_reason = 'done' WHERE id = ?1`,
    )
      .bind(itemId)
      .run();
    const later = new Date('2026-11-05T11:00:00.000Z');
    expect((await repo.sweepAbandoned(later, 50)).abandoned).toBe(1);
    expect((await repo.sweepExpired(later, 50)).expired).toBe(1);
    expect(await purgesOf(video)).toHaveLength(1);
    expect(await storedOf(OWNER_ACCOUNT_ID)).toBe(60);
    for (const purge of await repo.duePurges(10)) {
      await repo.purgeDone(purge.id);
    }
    expect(await storedOf(OWNER_ACCOUNT_ID)).toBeNull();
  });

  it('never goes below zero', async () => {
    await expect(
      env.DB.prepare(`INSERT INTO attachment_account_bytes (account_id, bytes) VALUES (?1, -1)`)
        .bind(OWNER_ACCOUNT_ID)
        .run(),
    ).rejects.toThrow(/CHECK/);
  });

  it('is written by no library statement: 0071’s triggers are its only writers', () => {
    const writes =
      /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+attachment_account_bytes\b/i;
    const offenders = Object.entries(env.TEST_LIBRARY_SOURCES)
      .filter(([path, text]) => !path.endsWith('.spec.ts') && writes.test(text))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});

describe('hourlyRetryAtOf (#1577)', () => {
  const at = '2026-11-04T10:00:00.000Z';
  const minute = (n: number): string =>
    new Date(Date.parse('2026-11-04T09:00:00.000Z') + n * 60_000).toISOString();

  it('waits for the oldest upload when the count is full', () => {
    const window = Array.from({ length: ATTACHMENT_UPLOADS_PER_HOUR }, (_, i) => ({
      createdAt: minute(1 + (i % 50)),
      sizeBytes: 1,
    }));
    expect(hourlyRetryAtOf(window, 1, at)).toBe('2026-11-04T10:01:00.000Z');
  });

  it('waits until enough bytes have left the window when the bytes refused it, not only the oldest upload', () => {
    const window = [
      { createdAt: minute(5), sizeBytes: 100 },
      { createdAt: minute(10), sizeBytes: 400_000_000 },
      { createdAt: minute(20), sizeBytes: 400_000_000 },
      { createdAt: minute(30), sizeBytes: 150_000_000 },
    ];
    // 950,000,100 bytes; 200,000,000 more fits only once the 10th minute's upload has left the window.
    expect(hourlyRetryAtOf(window, 200_000_000, at)).toBe('2026-11-04T10:10:00.000Z');
    expect(hourlyRetryAtOf(window, 50_000_000, at)).toBe('2026-11-04T10:05:00.000Z');
    expect(hourlyRetryAtOf(window, 49_999_900, at), 'it fits now').toBe(at);
  });
});

describe('sweepAbandoned', () => {
  const LATER = new Date('2026-11-05T11:00:00.000Z');

  it('abandons unfinished and unsent uploads after a day, and frames follow their video', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const uploading = await seedFile(slug, {}, { uploading: true });
    const unsent = await seedFile(slug);
    const video = await seedFile(slug, {}, { kind: 'video' });
    const frame = await seedFile(slug, { parentId: video, frameMs: 0 });
    const sent = await seedFile(slug);
    await linkToItem(slug, itemId, [sent]);
    const fresh = await seedFile(slug, { at: '2026-11-05T10:30:00.000Z' });

    // The frame is judged too (it is a ready frame, never linked, so the pass leaves it) and follows its video.
    expect(await repo.sweepAbandoned(LATER, 50)).toEqual({ abandoned: 3, examined: 5 });
    const reasons = (
      await env.DB.prepare(`SELECT id, deleted_reason FROM attachments ORDER BY id`).all<{
        id: string;
        deleted_reason: string | null;
      }>()
    ).results;
    expect(Object.fromEntries(reasons.map((row) => [row.id, row.deleted_reason]))).toEqual({
      [uploading]: 'abandoned',
      [unsent]: 'abandoned',
      [video]: 'abandoned',
      [frame]: 'abandoned',
      [sent]: null,
      [fresh]: null,
    });
    expect(await repo.sweepAbandoned(LATER, 50), 'the next pass starts where this one stopped').toEqual({
      abandoned: 0,
      examined: 0,
    });
  });

  it('walks at most `limit` files per pass and goes on from there', async () => {
    const slug = await seedGitHubProject();
    const ids = [await seedFile(slug), await seedFile(slug), await seedFile(slug)];
    expect(await repo.sweepAbandoned(LATER, 2)).toEqual({ abandoned: 2, examined: 2 });
    expect(await repo.sweepAbandoned(LATER, 2)).toEqual({ abandoned: 1, examined: 1 });
    const states = await env.DB.prepare(
      `SELECT count(*) AS n FROM attachments WHERE id IN (?1, ?2, ?3) AND state = 'deleted'`,
    )
      .bind(...ids)
      .first();
    expect(states).toEqual({ n: 3 });
  });
});

describe('sweepExpired', () => {
  const LATER = new Date('2026-11-05T11:00:00.000Z');

  it('keeps a file while any link holds it: an open task forever, a closed one and a link for the kind’s days', async () => {
    const { slug } = await seedTrackerProject();
    const openItem = await seedTrackerItem(slug, 1);
    const closedItem = await seedTrackerItem(slug, 2);
    await env.DB.prepare(
      `UPDATE items SET status = 'done', closed_at = '2026-01-01T00:00:00.000Z', closed_reason = 'done' WHERE id = ?1`,
    )
      .bind(closedItem)
      .run();
    const onOpen = await seedFile(slug);
    const onClosed = await seedFile(slug);
    const onBoth = await seedFile(slug);
    const recentClosedVideo = await seedFile(slug, {}, { kind: 'video' });
    await linkToItem(slug, openItem, [onOpen, onBoth], owner(OWNER), LONG_AGO);
    await linkToItem(slug, closedItem, [onClosed, onBoth], owner(OWNER), LONG_AGO);
    await env.DB.prepare(`UPDATE items SET closed_at = '2026-10-20T00:00:00.000Z' WHERE id = ?1`)
      .bind(closedItem)
      .run();
    await linkToItem(slug, closedItem, [recentClosedVideo], owner(OWNER), LONG_AGO);
    const oldChat = await seedFile(slug);
    await env.DB.batch(
      repo.linkStatements(
        slug,
        [oldChat],
        {
          column: 'chat_message_id',
          sql: '?',
          params: [await seedChatMessage(slug, OWNER_ACCOUNT_ID, '2026-03-01T00:00:00.000Z')],
        },
        owner(OWNER),
        '2026-03-01T00:00:00.000Z',
      ),
    );

    // Closed 2026-10-20: 16 days before LATER — inside 180 days for an image, inside 30 for a video.
    expect((await repo.sweepExpired(LATER, 50)).expired).toBe(1);
    const state = async (id: string) =>
      (
        await env.DB.prepare(`SELECT state FROM attachments WHERE id = ?1`)
          .bind(id)
          .first<{ state: string }>()
      )?.state;
    expect(await state(oldChat)).toBe('deleted');
    expect(await state(onOpen)).toBe('ready');
    expect(await state(onBoth)).toBe('ready');
    expect(await state(onClosed)).toBe('ready');
    expect(await state(recentClosedVideo)).toBe('ready');

    const muchLater = new Date('2026-12-01T00:00:00.000Z');
    expect((await repo.sweepExpired(muchLater, 50)).expired, 'the video, 42 days after closing').toBe(1);
    expect(await state(recentClosedVideo)).toBe('deleted');
    expect(await state(onClosed)).toBe('ready');
    expect((await repo.sweepExpired(new Date('2027-05-01T00:00:00.000Z'), 50)).expired).toBe(1);
    expect(await state(onClosed)).toBe('deleted');
    expect(await state(onBoth), 'its open task holds it').toBe('ready');
  });

  it('judges a reopened task again when it closes again, and a file on a closed task’s comment', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    const onItem = await seedFile(slug);
    const onComment = await seedFile(slug);
    await linkToItem(slug, itemId, [onItem], owner(OWNER), LONG_AGO);
    await env.DB.batch(
      repo.linkStatements(
        slug,
        [onComment],
        { column: 'comment_id', sql: '?', params: [await seedComment(itemId)] },
        owner(OWNER),
        LONG_AGO,
      ),
    );
    const close = async (at: string | null) =>
      env.DB.prepare(`UPDATE items SET status = ?2, closed_at = ?3, closed_reason = ?4 WHERE id = ?1`)
        .bind(itemId, at === null ? 'proposed' : 'done', at, at === null ? null : 'done')
        .run();
    await close('2026-01-01T00:00:00.000Z');
    await close(null);
    expect((await repo.sweepExpired(LATER, 50)).expired, 'reopened: held').toBe(0);
    await close('2026-04-01T00:00:00.000Z');
    expect((await repo.sweepExpired(LATER, 50)).expired, 'closed again, 218 days before').toBe(2);
  });

  it('counts from the sending for a file attached to a task closed long before, and does expire it', async () => {
    const { slug } = await seedTrackerProject();
    const itemId = await seedTrackerItem(slug, 1);
    await env.DB.prepare(
      `UPDATE items SET status = 'done', closed_at = '2026-01-01T00:00:00.000Z', closed_reason = 'done' WHERE id = ?1`,
    )
      .bind(itemId)
      .run();
    // The items' pass is already past this task when the file arrives.
    await repo.sweepExpired(LATER, 50);
    const file = await seedFile(slug);
    const video = await seedFile(slug, {}, { kind: 'video' });
    await linkToItem(slug, itemId, [file, video]);
    expect((await repo.sweepExpired(new Date('2026-11-20T00:00:00.000Z'), 50)).expired, 'just sent').toBe(0);
    expect((await repo.sweepExpired(new Date('2026-12-10T00:00:00.000Z'), 50)).expired, 'the video').toBe(1);
    expect((await repo.sweepExpired(new Date('2027-06-01T00:00:00.000Z'), 50)).expired, 'the file').toBe(1);
    expect(await purgesOf(file)).toHaveLength(1);
  });

  describe('misses no file and catches up (#1584)', () => {
    const FAR = new Date('2027-06-01T00:00:00.000Z');
    const close = (itemId: number, at: string) =>
      env.DB.prepare(`UPDATE items SET status = 'done', closed_at = ?2, closed_reason = 'done' WHERE id = ?1`)
        .bind(itemId, at)
        .run();
    const linkIds = async (): Promise<number[]> =>
      (await env.DB.prepare(`SELECT id FROM attachment_links ORDER BY id`).all<{ id: number }>()).results.map(
        (row) => row.id,
      );
    const stateOf = async (id: string) =>
      (
        await env.DB.prepare(`SELECT state FROM attachments WHERE id = ?1`)
          .bind(id)
          .first<{ state: string }>()
      )?.state;

    it('expires a file whose link took the id of a removed one the pass had walked', async () => {
      const { slug } = await seedTrackerProject();
      const itemId = await seedTrackerItem(slug, 1);
      await close(itemId, LONG_AGO);
      const kept = await seedFile(slug);
      const removed = await seedFile(slug);
      await linkToItem(slug, await seedTrackerItem(slug, 2), [kept, removed], owner(OWNER), LONG_AGO);
      const before = await linkIds();
      await repo.sweepExpired(LATER, 50);
      // The way an account's deletion takes links: with their file, by cascade.
      await env.DB.prepare(`DELETE FROM attachments WHERE id = ?1`).bind(removed).run();
      const late = await seedFile(slug);
      await linkToItem(slug, itemId, [late]);
      expect(await linkIds(), 'SQLite gives the freed id again').toEqual(before);
      expect((await repo.sweepExpired(FAR, 50)).expired).toBe(1);
      expect(await stateOf(late)).toBe('deleted');
      expect(await stateOf(kept), 'its open task holds it').toBe('ready');
    });

    it('expires the files of a task closed with a time the pass had already gone by', async () => {
      const { slug } = await seedTrackerProject();
      const first = await seedTrackerItem(slug, 1);
      const second = await seedTrackerItem(slug, 2);
      const file = await seedFile(slug);
      await linkToItem(slug, first, [file], owner(OWNER), LONG_AGO);
      await close(second, '2026-03-01T00:00:00.000Z');
      await repo.sweepExpired(LATER, 50);
      await close(first, '2026-02-01T00:00:00.000Z');
      expect((await repo.sweepExpired(LATER, 50)).expired).toBe(1);
      expect(await stateOf(file)).toBe('deleted');
    });

    it.each([
      ['before where the pass started', '2026-01-01T00:00:00.000Z'],
      ['between where it started and where it stops (#1598)', '2026-02-15T00:00:00.000Z'],
    ])('does not go by a task closed %s while it ran', async (_where, closedAt) => {
      const { slug } = await seedTrackerProject();
      const first = await seedTrackerItem(slug, 1);
      const second = await seedTrackerItem(slug, 2);
      const third = await seedTrackerItem(slug, 3);
      const file = await seedFile(slug, {}, { kind: 'video' });
      await linkToItem(slug, first, [file], owner(OWNER), LONG_AGO);
      await linkToItem(slug, third, [await seedFile(slug, {}, { kind: 'video' })], owner(OWNER), LONG_AGO);
      await close(second, '2026-02-01T00:00:00.000Z');
      await repo.sweepExpired(LATER, 50);
      await close(third, '2026-03-01T00:00:00.000Z');
      // Set, since other cases' closed tasks stay in the table and the passes went on over them.
      await env.DB.prepare(`UPDATE attachment_sweeps SET at = ?1, ref = ?2 WHERE name LIKE 'expired-items-%'`)
        .bind('2026-02-01T00:00:00.000Z', String(second))
        .run();
      // The closing lands after the pass chose its tasks and before it stores where it stopped.
      let isClosed = false;
      const racing = new Proxy(env.DB, {
        get(target, property) {
          if (property === 'prepare') {
            return (sql: string) => {
              const statement = target.prepare(sql);
              return sql.includes(`deleted_reason = 'expired'`)
                ? new Proxy(statement, {
                    get(inner, name) {
                      if (name !== 'bind') return Reflect.get(inner, name) as unknown;
                      return (...values: unknown[]) => {
                        const bound = inner.bind(...values);
                        return {
                          all: async () => {
                            const result = await bound.all();
                            if (!isClosed) {
                              isClosed = true;
                              await close(first, closedAt);
                            }
                            return result;
                          },
                        };
                      };
                    },
                  })
                : statement;
            };
          }
          const member: unknown = Reflect.get(target, property);
          return typeof member === 'function'
            ? (member as (...a: unknown[]) => unknown).bind(target)
            : member;
        },
      });
      await new AttachmentsRepo(racing).sweepExpired(LATER, 50);
      expect(isClosed).toBe(true);
      await repo.sweepExpired(LATER, 50);
      expect(await stateOf(file)).toBe('deleted');
    });

    it('goes on from a full pass until nothing is due, and only the passes left behind go on', async () => {
      const { slug } = await seedTrackerProject();
      const files: string[] = [];
      for (let number = 1; number <= 5; number += 1) {
        const itemId = await seedTrackerItem(slug, number);
        const file = await seedFile(slug);
        await linkToItem(slug, itemId, [file], owner(OWNER), LONG_AGO);
        await close(itemId, `2026-01-0${String(number)}T00:00:00.000Z`);
        files.push(file);
      }
      expect((await repo.sweepExpired(LATER, 2)).behind).toBe(6);
      let runs = 0;
      while ((await repo.sweepExpired(LATER, 2, { onlyBehind: true })).behind > 0) {
        runs += 1;
        // Tasks are never deleted, so other cases' closed ones are walked too.
        expect(runs, 'it ends').toBeLessThan(500);
      }
      expect(await Promise.all(files.map(stateOf))).toEqual(files.map(() => 'deleted'));
      expect(await repo.sweepExpired(LATER, 2, { onlyBehind: true }), 'nothing left to do').toEqual({
        expired: 0,
        holders: 0,
        behind: 0,
      });
    });

    /** `count` ready pictures sent long ago: on the task itself, or on comments of it, ten each. */
    async function seedMany(slug: string, itemId: number, count: number, place: 'task' | 'comments') {
      const prefix = ulidFloorOf(new Date(LONG_AGO)).slice(0, 10) + (place === 'task' ? 'T' : 'C');
      const numbers = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ?1 - 1)`;
      await env.DB.prepare(
        `${numbers} INSERT INTO attachments (id, account_id, project_slug, name, size_bytes, media_type, kind, state,
           client_key, created_at, ready_at)
         SELECT ?2 || printf('%015d', CAST(?5 AS INTEGER) * 100000 + i), ?3, ?4, 'f', 1, 'image/png', 'image', 'ready',
           'many-file-' || CAST(?5 AS INTEGER) || '-' || i || substr(?2, 11), ?6, ?6 FROM n`,
      )
        .bind(count, prefix, OWNER_ACCOUNT_ID, slug, itemId, LONG_AGO)
        .run();
      if (place === 'comments') {
        await env.DB.prepare(
          `${numbers} INSERT INTO comments (item_id, kind, author_kind, author, body, created_at)
           SELECT ?2, 'comment', 'owner', 'o', 'c' || i, ?3 FROM n`,
        )
          .bind(Math.ceil(count / 10), itemId, LONG_AGO)
          .run();
      }
      const target =
        place === 'task'
          ? `item_id, created_at) SELECT a.id, ?1, ?3`
          : `comment_id, created_at) SELECT a.id, (SELECT c.id FROM comments c WHERE c.item_id = ?1
               AND c.body = 'c' || ((CAST(substr(a.id, 12) AS INTEGER) % 100000) / 10)), ?3`;
      await env.DB.prepare(
        `INSERT INTO attachment_links (attachment_id, ${target} FROM attachments a
         WHERE a.project_slug = ?2 AND a.id LIKE ?4 ORDER BY a.id`,
      )
        .bind(itemId, slug, LONG_AGO, `${prefix}%`)
        .run();
    }
    const readyOf = async (slug: string) =>
      (
        await env.DB.prepare(
          `SELECT count(*) AS n FROM attachments WHERE project_slug = ?1 AND state = 'ready'`,
        )
          .bind(slug)
          .first<{ n: number }>()
      )?.n;
    /** The links' passes are past every link there is, so only a closing brings the clean-up to a file. */
    const passLinks = () =>
      env.DB.prepare(
        `INSERT INTO attachment_sweeps (name, at, ref)
         SELECT n.name, '', (SELECT CAST(MAX(id) AS TEXT) FROM attachment_links)
         FROM (SELECT 'expired-links-video' AS name UNION SELECT 'expired-links-other') n WHERE true
         ON CONFLICT (name) DO UPDATE SET ref = excluded.ref, behind = 0`,
      ).run();
    const metered = () => {
      let read = 0;
      const db = new Proxy(env.DB, {
        get(target, property) {
          if (property !== 'prepare') {
            const member: unknown = Reflect.get(target, property);
            return typeof member === 'function'
              ? (member as (...a: unknown[]) => unknown).bind(target)
              : member;
          }
          const wrap = (statement: D1PreparedStatement): unknown => ({
            bind: (...values: unknown[]) => wrap(statement.bind(...values)),
            all: async () => {
              const result = await statement.all();
              read += result.meta.rows_read;
              return result;
            },
            run: async () => {
              const result = await statement.run();
              read += result.meta.rows_read;
              return result;
            },
            first: async () => {
              const result = await statement.all();
              read += result.meta.rows_read;
              return result.results[0] ?? null;
            },
          });
          return (sql: string) => wrap(target.prepare(sql));
        },
      });
      return { repo: new AttachmentsRepo(db), read: () => read };
    };

    it.each(['task', 'comments'] as const)(
      'goes on inside one task with thousands of files (on its %s), each run at the same cost',
      async (place) => {
        const { slug } = await seedTrackerProject();
        const big = await seedTrackerItem(slug, 1);
        const later = await seedTrackerItem(slug, 2);
        const COUNT = 3_000;
        await seedMany(slug, big, COUNT, place);
        const last = await seedFile(slug);
        await linkToItem(slug, later, [last], owner(OWNER), LONG_AGO);
        await passLinks();
        await repo.sweepExpired(LATER, 200);
        await close(big, '2026-02-01T00:00:00.000Z');
        await close(later, '2026-02-02T00:00:00.000Z');
        const costs: number[] = [];
        while ((await readyOf(slug)) !== 0) {
          const meter = metered();
          await meter.repo.sweepExpired(LATER, 200, { files: 300, onlyBehind: true });
          costs.push(meter.read());
          expect(costs.length, 'the later task waits for the files before it, never longer').toBeLessThan(
            COUNT / 100,
          );
        }
        console.info('expiry inside one task', place, JSON.stringify(costs));
        expect(Math.max(...costs)).toBeLessThanOrEqual(place === 'task' ? 4_000 : 14_000);
        // The files retired so far make no run dearer: the last third costs no more than the first.
        const third = Math.floor(costs.length / 3);
        expect(Math.max(...costs.slice(-third - 1, -1))).toBeLessThanOrEqual(
          Math.max(...costs.slice(0, third)) * 1.1,
        );
      },
    );

    it('retires at most `files` in one run, and leaves every pass a share of them', async () => {
      const { slug } = await seedTrackerProject();
      const itemId = await seedTrackerItem(slug, 1);
      await seedMany(slug, itemId, 100, 'task');
      await seedMany(slug, itemId, 100, 'comments');
      const chat = await seedFile(slug);
      await repo.sweepExpired(LATER, 200, { files: 1 });
      await passLinks();
      await env.DB.batch(
        repo.linkStatements(
          slug,
          [chat],
          {
            column: 'chat_message_id',
            sql: '?',
            params: [await seedChatMessage(slug, OWNER_ACCOUNT_ID, LONG_AGO)],
          },
          owner(OWNER),
          LONG_AGO,
        ),
      );
      await close(itemId, '2026-01-01T00:00:00.000Z');
      const run = await repo.sweepExpired(LATER, 200, { files: 36 });
      expect(run.expired).toBeLessThanOrEqual(36);
      expect(run.behind).toBeGreaterThanOrEqual(2);
      expect(await stateOf(chat), 'the last pass had its share').toBe('deleted');
    });

    it('starts a task again when it closes again while the pass is inside it', async () => {
      const { slug } = await seedTrackerProject();
      const itemId = await seedTrackerItem(slug, 1);
      await seedMany(slug, itemId, 60, 'task');
      await passLinks();
      await repo.sweepExpired(LATER, 200);
      await close(itemId, '2026-01-01T00:00:00.000Z');
      await repo.sweepExpired(LATER, 20, { files: 120 });
      expect(await readyOf(slug)).toBe(40);
      await env.DB.prepare(
        `UPDATE items SET status = 'proposed', closed_at = NULL, closed_reason = NULL WHERE id = ?1`,
      )
        .bind(itemId)
        .run();
      await repo.sweepExpired(LATER, 20, { files: 120 });
      expect(await readyOf(slug), 'reopened: held').toBe(40);
      await close(itemId, '2026-01-02T00:00:00.000Z');
      for (let run = 0; run < 5; run += 1) {
        await repo.sweepExpired(LATER, 20, { files: 120 });
      }
      expect(await readyOf(slug)).toBe(0);
    });

    it('goes on at the next hour after a closing moved it back', async () => {
      const { slug } = await seedTrackerProject();
      const itemId = await seedTrackerItem(slug, 1);
      const file = await seedFile(slug);
      await linkToItem(slug, itemId, [file], owner(OWNER), LONG_AGO);
      await close(await seedTrackerItem(slug, 2), '2026-03-01T00:00:00.000Z');
      while ((await repo.sweepExpired(LATER, 200)).behind > 0) {
        /* catching up */
      }
      await close(itemId, '2026-02-01T00:00:00.000Z');
      await repo.sweepExpired(LATER, 200, { onlyBehind: true });
      expect(await stateOf(file)).toBe('deleted');
    });
  });
});

describe('ulidFloorOf', () => {
  it('never falls as time goes on, over every digit it carries', () => {
    const instants = [
      0,
      1,
      31,
      32,
      1023,
      1024,
      2 ** 35 - 1,
      2 ** 35,
      Date.parse(NOW),
      Date.parse(NOW) + 1,
      2 ** 43,
    ];
    const floors = instants.map((at) => ulidFloorOf(new Date(at)));
    expect([...floors].sort()).toEqual(floors);
    expect(new Set(floors).size).toBe(floors.length);
  });

  it('is never above an id made at the same instant, and above every id made before it', () => {
    for (const at of [Date.parse(NOW), 32 ** 3 * 1000, 2 ** 40]) {
      const floor = ulidFloorOf(new Date(at));
      expect(floor).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      for (let index = 0; index < 20; index += 1) {
        expect(newUlid(at) >= floor).toBe(true);
        expect(newUlid(at - 1) < floor).toBe(true);
      }
    }
  });
});

describe('pruneCounters', () => {
  it('drops past days and the totals of jobs that can never read again', async () => {
    const slug = await seedGitHubProject();
    const live = await seedJob(slug);
    const done = await seedJob(slug, { state: 'finished' });
    await repo.takeRead(OWNER_ACCOUNT_ID, { ...BIG_BUDGET, day: '2026-11-03' }, null);
    await repo.takeRead(OWNER_ACCOUNT_ID, BIG_BUDGET, {
      jobId: live,
      fileBytes: 1,
      requestsMax: 9,
      bytesMax: 9,
    });
    await repo.takeRead(OWNER_ACCOUNT_ID, BIG_BUDGET, {
      jobId: done,
      fileBytes: 1,
      requestsMax: 9,
      bytesMax: 9,
    });
    await repo.pruneCounters(DAY);
    expect((await env.DB.prepare(`SELECT day FROM attachment_usage`).all()).results).toEqual([{ day: DAY }]);
    expect((await env.DB.prepare(`SELECT job_id FROM attachment_job_usage`).all()).results).toEqual([
      { job_id: live },
    ]);
  });
});
