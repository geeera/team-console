import { env } from 'cloudflare:test';
import {
  ATTACHMENT_PART_BYTES,
  isAttachmentDto,
  isAttachmentUploadDto,
  type AttachmentDto,
  type AttachmentPartDto,
  type AttachmentUploadDto,
} from '@shared/contracts';
import type { ApiEnv } from '../env';
import { SESSION_COOKIE } from '../auth/session';
import { fetchApi, type ApiRequest } from './access-kit';
import { enqueueJob, enrolRunner, sendAsRunner, type TestRunner } from './runner-kit';
import { seedAccountProject, seedSessionUser, type SessionUser } from './session-kit';
import { newKey } from './tracker-kit';

/**
 * Test-only kit for the attachment routes (#1555): requests as the owner's console sends them (the local bypass owner
 * unless `as` names other headers), the three upload steps, and sample bytes.
 */

export const P = '/api/v1/projects';

export interface FileRequest {
  /** A signed-in user (its session cookie); under the local bypass a live session is its user. */
  readonly as?: Pick<SessionUser, 'cookie'>;
  readonly headers?: Record<string, string>;
  readonly bindings?: ApiEnv;
  readonly logSink?: (line: string) => void;
}

export async function call(
  method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  options: FileRequest = {},
): Promise<Response> {
  const isBytes = body instanceof Uint8Array;
  const headers: Record<string, string> =
    method === 'GET' || method === 'HEAD'
      ? {}
      : {
          'Sec-Fetch-Site': 'same-origin',
          'Content-Type': isBytes ? 'application/octet-stream' : 'application/json',
          // A browser sends the length of a byte body; a Request built in the test does not by itself.
          ...(isBytes ? { 'Content-Length': String(body.byteLength) } : {}),
          'Idempotency-Key': newKey(),
        };
  const request: ApiRequest = {
    method,
    headers: {
      ...headers,
      ...(options.as === undefined ? {} : { Cookie: `${SESSION_COOKIE}=${options.as.cookie}` }),
      ...options.headers,
    },
    ...(body === undefined ? {} : { body: isBytes ? body : JSON.stringify(body) }),
    ...(options.logSink === undefined ? {} : { logSink: options.logSink }),
  };
  return fetchApi(path, options.bindings ?? (env as ApiEnv), request);
}

/** Bindings without the bucket: files are off. */
export function filesOff(): ApiEnv {
  const { FILES: _bucket, ...rest } = env as ApiEnv;
  return rest;
}

let keys = 0;
export const clientKeyOf = (): string =>
  `ck-${String(++keys).padStart(6, '0')}-${crypto.randomUUID().slice(0, 8)}`;

export async function createFile(
  slug: string,
  bytes: Uint8Array,
  options: FileRequest & { name?: string; parentId?: string; frameMs?: number } = {},
): Promise<AttachmentUploadDto> {
  const response = await call(
    'POST',
    `${P}/${slug}/attachments`,
    {
      name: options.name ?? 'shot.png',
      sizeBytes: bytes.byteLength,
      clientKey: clientKeyOf(),
      ...(options.parentId === undefined
        ? {}
        : { parentId: options.parentId, frameMs: options.frameMs ?? 0 }),
    },
    options,
  );
  if (response.status !== 201) {
    throw new Error(`create answered ${String(response.status)}: ${await response.text()}`);
  }
  const dto: unknown = await response.json();
  if (!isAttachmentUploadDto(dto)) {
    throw new Error('create answered an unexpected body');
  }
  return dto;
}

export async function sendParts(
  slug: string,
  upload: AttachmentUploadDto,
  bytes: Uint8Array,
  options: FileRequest = {},
): Promise<AttachmentPartDto[]> {
  const parts: AttachmentPartDto[] = [];
  for (let n = 1; n <= upload.partCount; n += 1) {
    const chunk = bytes.subarray((n - 1) * ATTACHMENT_PART_BYTES, n * ATTACHMENT_PART_BYTES);
    const response = await call(
      'PUT',
      `${P}/${slug}/attachments/${upload.attachment.id}/parts/${String(n)}`,
      chunk,
      options,
    );
    if (response.status !== 200) {
      throw new Error(`part ${String(n)} answered ${String(response.status)}: ${await response.text()}`);
    }
    parts.push((await response.json()) as AttachmentPartDto);
  }
  return parts;
}

/** Create, every part, complete: the ready (or refused) file. */
export async function uploadFile(
  slug: string,
  bytes: Uint8Array,
  options: FileRequest & { name?: string; parentId?: string; frameMs?: number } = {},
): Promise<AttachmentDto> {
  const upload = await createFile(slug, bytes, options);
  const parts = await sendParts(slug, upload, bytes, options);
  const response = await call(
    'POST',
    `${P}/${slug}/attachments/${upload.attachment.id}/complete`,
    { parts },
    options,
  );
  if (response.status !== 200) {
    throw new Error(`complete answered ${String(response.status)}: ${await response.text()}`);
  }
  const dto: unknown = await response.json();
  if (!isAttachmentDto(dto)) {
    throw new Error('complete answered an unexpected body');
  }
  return dto;
}

/** A PNG header of `width` × `height` and `size` bytes in all. */
export function pngOf(width = 4, height = 4, size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

export const textOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Links a file to a chat message by SQL: for a case about reading, without a send and its job. */
export async function linkToChat(slug: string, attachmentId: string): Promise<void> {
  const project = await env.DB.prepare(`SELECT account_id FROM projects WHERE slug = ?1`)
    .bind(slug)
    .first<{ account_id: string }>();
  const message = `01M6YSNJ0000000000CM${crypto
    .randomUUID()
    .replace(/-/g, '')
    .slice(0, 6)
    .toUpperCase()
    .replace(/[ILOU]/g, '0')}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO chat_messages (id, account_id, project_slug, author_kind, body, created_at)
       VALUES (?1, ?2, ?3, 'owner', 'see this', '2026-12-23T10:00:00.000Z')`,
    ).bind(message, project?.account_id ?? '', slug),
    env.DB.prepare(
      `INSERT INTO attachment_links (attachment_id, chat_message_id, created_at) VALUES (?1, ?2, '2026-12-23T10:00:00.000Z')`,
    ).bind(attachmentId, message),
  ]);
}

/** The account's counter row for today, set to `writes`/`reads` (to stand at a budget's edge). */
export async function setUsage(accountId: string, usage: { writes?: number; reads?: number }): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare(
    `INSERT INTO attachment_usage (day, account_id, writes, reads) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT (day, account_id) DO UPDATE SET writes = excluded.writes, reads = excluded.reads`,
  )
    .bind(day, accountId, usage.writes ?? 0, usage.reads ?? 0)
    .run();
}

/** Every counter and the outbox emptied: they are environment-wide, and D1 is shared by a spec file's cases. */
export async function resetFileCounters(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM attachment_usage`),
    env.DB.prepare(`DELETE FROM attachment_job_usage`),
  ]);
}

/** A signed-in owner of a fresh account, and a console-tracker project of it: limits and counters of its own. */
export async function seedFileOwner(): Promise<{ owner: SessionUser; slug: string; keyPrefix: string }> {
  const owner = await seedSessionUser('owner');
  const project = await seedAccountProject(owner.account, { tracker: 'console' });
  return { owner, slug: project.slug, keyPrefix: project.keyPrefix ?? '' };
}

/** A job of `kind` enqueued by `owner` and claimed by a runner of the owner's account that serves the project alone. */
export async function claimJobOf(
  owner: SessionUser,
  slug: string,
  kind: string,
): Promise<{ runner: TestRunner; jobId: string; jobToken: string }> {
  const jobId = await enqueueJob(slug, { kind }, owner);
  const claimed = await claimNextJobOf(owner, slug);
  if (claimed.jobId !== jobId) {
    throw new Error('the claim took another job than the seeded one');
  }
  return claimed;
}

/** The project's next queued job (a chat message queues its own), claimed the same way. */
export async function claimNextJobOf(
  owner: SessionUser,
  slug: string,
): Promise<{ runner: TestRunner; jobId: string; jobToken: string }> {
  const runner = await enrolRunner(owner.account.id, {
    allowedProjects: [slug],
    projectScope: 'selected',
    as: owner,
  });
  const response = await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {});
  if (response.status !== 200) {
    throw new Error(`claiming answered ${String(response.status)}: ${await response.text()}`);
  }
  const claim = (await response.json()) as { job: { id: string }; jobToken: string };
  return { runner, jobId: claim.job.id, jobToken: claim.jobToken };
}
