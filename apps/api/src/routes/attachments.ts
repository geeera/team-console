import { Hono } from 'hono';
import {
  ATTACHMENTS_PER_MESSAGE_MAX,
  ATTACHMENT_ACCOUNT_MAX_BYTES,
  ATTACHMENT_FILE_MAX_BYTES,
  ATTACHMENT_PART_BYTES,
  ATTACHMENT_PART_REQUESTS_FACTOR,
  ATTACHMENT_SNIFF_BYTES,
  attachmentPartCountOf,
  attachmentPartLengthOf,
  checkCompleteAttachmentInput,
  checkCreateAttachmentInput,
  checkLinkAttachmentsInput,
  isUlid,
  type AttachmentLimitsDto,
  type AttachmentListDto,
  type AttachmentUploadDto,
  type CreateAttachmentInput,
} from '@shared/contracts';
import { newUlid, problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  AttachmentsRepo,
  attachmentObjectKeyOf,
  isAttachmentLinkRefusal,
  type AttachmentRecord,
} from '@worker/db';
import { sniffFile } from '@worker/read-models';
import {
  attachmentDtoOf,
  attachmentInvalid,
  attachmentNotFound,
  budgetOf,
  budgetSpent,
  byteRangeOf,
  contentHeadersOf,
  environmentMaxBytesOf,
  filesOf,
  jobReadCapsOf,
  linkerOf,
  quotaFull,
  storageFailed,
  uploaderOf,
  viewerOf,
} from '../attachments/attachment-http';
import { linkProblemOf, linkRaceProblem } from '../attachments/attachment-links';
import { withJobTokenHold } from '../auth/job-auth';
import { trackerAccess, trackerProjectOfContext } from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import { jsonBody } from '../json-body';
import { canManageProject } from '../projects/lookup';
import { itemOf, trackerProjectOf, trackerWriteRefusal } from '../tracker/context';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { jobAuditOf } from './jobs';

type Context = WorkerContext<ApiEnv>;

/** The complete body: up to 40 parts of `{n, etag}`. */
const COMPLETE_MAX_BYTES = 16 * 1024;

/**
 * Files on tasks, comments and chat messages (#1555, ADR 0016), under `/api/v1/projects/:slug`: limits, the upload
 * (create → parts → complete), delete, metadata, content, an item's files and linking files to an item. Every route
 * is behind the tracker matrix and the scoped project lookup; the reader and link rules are `AttachmentsRepo`'s; every
 * request that touches R2 first takes one from the account's daily budget, `DELETE` never.
 */
export function createAttachmentRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  const guard = {
    limits: trackerAccess('GET /api/v1/projects/:slug/attachments/limits'),
    create: trackerAccess('POST /api/v1/projects/:slug/attachments'),
    part: trackerAccess('PUT /api/v1/projects/:slug/attachments/:id/parts/:n'),
    complete: trackerAccess('POST /api/v1/projects/:slug/attachments/:id/complete'),
    remove: trackerAccess('DELETE /api/v1/projects/:slug/attachments/:id'),
    read: trackerAccess('GET /api/v1/projects/:slug/attachments/:id'),
    content: trackerAccess('GET /api/v1/projects/:slug/attachments/:id/content'),
    list: trackerAccess('GET /api/v1/projects/:slug/items/:key/attachments'),
    link: trackerAccess('POST /api/v1/projects/:slug/items/:key/attachments'),
  };
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/attachments/limits', guard.limits, async (c) => {
      c.header('Cache-Control', 'no-store');
      if (c.env.FILES === undefined) {
        return c.json({ enabled: false } satisfies AttachmentLimitsDto);
      }
      const project = trackerProjectOfContext(c);
      const body: AttachmentLimitsDto = {
        enabled: true,
        fileMaxBytes: ATTACHMENT_FILE_MAX_BYTES,
        filesPerMessageMax: ATTACHMENTS_PER_MESSAGE_MAX,
        partBytes: ATTACHMENT_PART_BYTES,
        accountMaxBytes: ATTACHMENT_ACCOUNT_MAX_BYTES,
        // The owner's alone: a member's answer has no such key, so it says nothing about what the account holds.
        ...(canManageProject(c, project)
          ? { accountUsedBytes: await new AttachmentsRepo(c.env.DB).usedBytes(project.account_id) }
          : {}),
      };
      return c.json(body);
    })

    .post('/:slug/attachments', guard.create, writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      const files = filesOf(c);
      if (files instanceof Response) {
        return files;
      }
      const input = checkCreateAttachmentInput(await jsonBody(c));
      if (!input.ok) {
        return attachmentInvalid(c, input.field, input.detail);
      }
      if (input.value.sizeBytes === 0) {
        return problem(c, { type: 'attachment-empty', title: 'The file is empty', status: 422 });
      }
      if (input.value.sizeBytes > ATTACHMENT_FILE_MAX_BYTES) {
        return problem(c, {
          type: 'attachment-too-large',
          title: 'The file is too large',
          status: 422,
          extensions: { limitBytes: ATTACHMENT_FILE_MAX_BYTES },
        });
      }
      return createUpload(c, files, input.value);
    })

    .put('/:slug/attachments/:id/parts/:n', guard.part, async (c) => {
      const files = filesOf(c);
      if (files instanceof Response) {
        return files;
      }
      const record = await ownUpload(c);
      const n = Number(c.req.param('n'));
      if (
        record === null ||
        record.state !== 'uploading' ||
        record.uploadId === null ||
        !/^\d{1,2}$/.test(c.req.param('n'))
      ) {
        return attachmentNotFound(c);
      }
      const expected = attachmentPartLengthOf(record.sizeBytes, n);
      const declared = c.req.header('Content-Length');
      const body = c.req.raw.body;
      if (expected === null || body === null || declared === undefined || declared !== String(expected)) {
        return problem(c, {
          type: 'attachment-part-length',
          title: 'The part has the wrong length',
          status: 422,
          detail: 'Each part is exactly what the declared size leaves for its number',
          extensions: { expectedBytes: expected ?? 0 },
        });
      }
      const now = new Date();
      const taken = await new AttachmentsRepo(c.env.DB).takePart(
        record.projectSlug,
        record.id,
        record.uploaderUserId,
        attachmentPartCountOf(record.sizeBytes) * ATTACHMENT_PART_REQUESTS_FACTOR,
        record.accountId,
        budgetOf(c.env, 'writes', now),
      );
      switch (taken) {
        case 'not-found':
          return attachmentNotFound(c);
        case 'budget':
          return budgetSpent(c, now);
        case 'parts-exhausted':
          return problem(c, {
            type: 'attachment-parts-exhausted',
            title: 'Too many part requests for this file',
            status: 409,
            detail: 'Start the upload again',
          });
        case 'taken':
          break;
      }
      try {
        // Streamed through: R2 needs the length up front, and the Worker never holds the part (decision 2).
        const upload = files.resumeMultipartUpload(
          attachmentObjectKeyOf(record.accountId, record.id),
          record.uploadId,
        );
        const part = await upload.uploadPart(n, body.pipeThrough(new FixedLengthStream(expected)));
        c.header('Cache-Control', 'no-store');
        return c.json({ n: part.partNumber, etag: part.etag });
      } catch (error: unknown) {
        return storageFailed(c, 'part', error);
      }
    })

    .post('/:slug/attachments/:id/complete', guard.complete, writeLimit(COMPLETE_MAX_BYTES), async (c) => {
      const files = filesOf(c);
      if (files instanceof Response) {
        return files;
      }
      const record = await ownUpload(c);
      if (record === null || (record.state === 'uploading' && record.uploadId === null)) {
        return attachmentNotFound(c);
      }
      if (record.state === 'ready') {
        c.header('Cache-Control', 'no-store');
        return c.json(attachmentDtoOf(record));
      }
      return completeUpload(c, files, record);
    })

    .delete('/:slug/attachments/:id', guard.remove, async (c) => {
      const files = filesOf(c);
      if (files instanceof Response) {
        return files;
      }
      const project = trackerProjectOfContext(c);
      const id = c.req.param('id');
      const repo = new AttachmentsRepo(c.env.DB);
      const record = isUlid(id) ? await repo.findReadable(project.slug, id, viewerOf(c)) : null;
      if (record === null) {
        return attachmentNotFound(c);
      }
      const at = new Date().toISOString();
      // Never budgeted (decision 10): a leaked secret can always be removed. The object goes through the outbox.
      const deleted = await repo.deleteByOwner(
        project.slug,
        record.id,
        at,
        jobAuditOf(c, project.account_id, at, 'attachment.deleted', record.id, {
          attachment: record.id,
          sizeBytes: record.sizeBytes,
        }),
      );
      if (!deleted) {
        return attachmentNotFound(c);
      }
      c.get('logger').info('attachment deleted', { slug: project.slug, attachment: record.id });
      return c.body(null, 204);
    })

    .get('/:slug/attachments/:id', guard.read, async (c) => {
      const files = filesOf(c);
      if (files instanceof Response) {
        return files;
      }
      const record = await readable(c);
      if (record === null) {
        return attachmentNotFound(c);
      }
      c.header('Cache-Control', 'no-store');
      return c.json(attachmentDtoOf(record));
    })

    .get('/:slug/attachments/:id/content', guard.content, async (c) => {
      const files = filesOf(c);
      if (files instanceof Response) {
        return files;
      }
      const record = await readable(c);
      if (record === null || record.state !== 'ready') {
        return attachmentNotFound(c);
      }
      const range = byteRangeOf(c.req.header('Range'), record.sizeBytes);
      if (range === 'unsatisfiable') {
        const refused = problem(c, {
          type: 'range-not-satisfiable',
          title: 'Range Not Satisfiable',
          status: 416,
          detail: 'One range of bytes=a-b, bytes=a- or bytes=-n inside the file',
        });
        refused.headers.set('Content-Range', `bytes */${String(record.sizeBytes)}`);
        return refused;
      }
      if (c.req.method === 'HEAD') {
        // The headers come from the row: a HEAD never reaches R2, so it spends no read of the budget either (#1577).
        return new Response(null, {
          status: range === null ? 200 : 206,
          headers: contentHeadersOf(record, range),
        });
      }
      const identity = c.get('identity');
      const caps = identity.kind === 'job' ? jobReadCapsOf(c, identity.jobId, record.sizeBytes) : null;
      if (caps === 'runner-too-old') {
        return problem(c, {
          type: 'runner-too-old',
          title: 'This runner cannot fetch a file this large',
          status: 409,
          detail: 'Update the runner: its proxy does not stream files',
        });
      }
      const now = new Date();
      const taken = await new AttachmentsRepo(c.env.DB).takeRead(
        record.accountId,
        budgetOf(c.env, 'reads', now),
        caps,
      );
      if (taken === 'budget') {
        return budgetSpent(c, now);
      }
      if (taken === 'job-limit') {
        return problem(c, {
          type: 'attachment-job-limit',
          title: 'This job has fetched its share of files',
          status: 409,
        });
      }
      let object: R2ObjectBody | null;
      try {
        object = await files.get(
          attachmentObjectKeyOf(record.accountId, record.id),
          range === null ? {} : { range },
        );
      } catch (error: unknown) {
        return storageFailed(c, 'content', error);
      }
      if (object === null) {
        // A ready row without its object is a bug or a purge in flight: logged by id, answered as missing.
        c.get('logger').error('attachment object missing', { attachment: record.id });
        return attachmentNotFound(c);
      }
      return new Response(object.body, {
        status: range === null ? 200 : 206,
        headers: contentHeadersOf(record, range),
      });
    })

    .get('/:slug/items/:key/attachments', guard.list, async (c) => {
      const files = filesOf(c);
      if (files instanceof Response) {
        return files;
      }
      const project = await trackerProjectOf(c);
      if (project instanceof Response) {
        return project;
      }
      const item = await itemOf(c, project);
      if (item instanceof Response) {
        return item;
      }
      const body = await itemAttachmentsOf(c, project.slug, item.id);
      c.header('Cache-Control', 'no-store');
      return c.json(body);
    })

    .post('/:slug/items/:key/attachments', guard.link, writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      const files = filesOf(c);
      if (files instanceof Response) {
        return files;
      }
      const project = await trackerProjectOf(c);
      if (project instanceof Response) {
        return project;
      }
      const notCutOver = trackerWriteRefusal(c, project);
      if (notCutOver !== null) {
        return notCutOver;
      }
      const item = await itemOf(c, project);
      if (item instanceof Response) {
        return item;
      }
      const input = checkLinkAttachmentsInput(await jsonBody(c));
      if (!input.ok) {
        return attachmentInvalid(c, input.field, input.detail);
      }
      const repo = new AttachmentsRepo(c.env.DB);
      const linker = linkerOf(c);
      const refusal = await linkProblemOf(c, repo, project.slug, input.value.ids, linker);
      if (refusal !== null) {
        return refusal;
      }
      const at = new Date().toISOString();
      try {
        // Linking writes rows only: no R2 operation, so no budget. Naturally idempotent: a repeat links nothing new.
        const linked = await withJobTokenHold(c, new Date(at), (hold) =>
          repo.linkToItem(
            project.slug,
            item.id,
            input.value.ids,
            linker,
            at,
            jobAuditOf(c, project.accountId, at, 'attachment.linked', String(item.number), {
              item: item.number,
              attachments: [...input.value.ids],
            }),
            hold,
          ),
        );
        if (linked instanceof Response) {
          return linked;
        }
      } catch (error: unknown) {
        if (isAttachmentLinkRefusal(error)) {
          return linkRaceProblem(c);
        }
        throw error;
      }
      c.get('logger').info('attachments linked', {
        slug: project.slug,
        number: item.number,
        count: input.value.ids.length,
      });
      c.header('Cache-Control', 'no-store');
      return c.json(await itemAttachmentsOf(c, project.slug, item.id));
    });
}

/** An item's files and its comments', as the caller reads them, frames under their video. */
async function itemAttachmentsOf(
  c: Context,
  projectSlug: string,
  itemId: number,
): Promise<AttachmentListDto> {
  const listed = await new AttachmentsRepo(c.env.DB).listForItem(projectSlug, itemId, viewerOf(c));
  return {
    attachments: listed.records.map((record) => ({
      ...attachmentDtoOf(record),
      frames: (listed.frames.get(record.id) ?? []).map(attachmentDtoOf),
    })),
    placements: listed.placements,
  };
}

/** The caller's own file of this project (any state but deleted), by the `:id` of the path. */
async function ownUpload(c: Context): Promise<AttachmentRecord | null> {
  const id = c.req.param('id') ?? '';
  return isUlid(id)
    ? new AttachmentsRepo(c.env.DB).findOwn(trackerProjectOfContext(c).slug, id, uploaderOf(c))
    : null;
}

/** The file of the path as the caller may read it ("Who reads a file"). */
async function readable(c: Context): Promise<AttachmentRecord | null> {
  const id = c.req.param('id') ?? '';
  return isUlid(id)
    ? new AttachmentsRepo(c.env.DB).findReadable(trackerProjectOfContext(c).slug, id, viewerOf(c))
    : null;
}

function uploadDtoOf(record: AttachmentRecord): AttachmentUploadDto {
  return {
    attachment: attachmentDtoOf(record),
    partBytes: ATTACHMENT_PART_BYTES,
    partCount: attachmentPartCountOf(record.sizeBytes),
  };
}

/** A repeat of the same client key answers the first file, as long as it is the same request from its uploader. */
function replayOf(c: Context, record: AttachmentRecord, input: CreateAttachmentInput): Response {
  const isSameRequest =
    record.uploaderUserId === uploaderOf(c) &&
    record.name === input.name &&
    record.sizeBytes === input.sizeBytes &&
    record.parentId === input.parentId &&
    record.frameMs === input.frameMs;
  if (!isSameRequest) {
    return attachmentInvalid(c, 'clientKey', 'This key was used for another file; send a new key');
  }
  if (record.state === 'deleted' || record.uploadId === null) {
    return attachmentNotFound(c);
  }
  c.header('Cache-Control', 'no-store');
  return c.json(uploadDtoOf(record), 200);
}

async function createUpload(c: Context, files: R2Bucket, input: CreateAttachmentInput): Promise<Response> {
  const project = trackerProjectOfContext(c);
  const repo = new AttachmentsRepo(c.env.DB);
  const earlier = await repo.findByClientKey(project.slug, input.clientKey);
  if (earlier !== null) {
    return replayOf(c, earlier, input);
  }
  const now = new Date();
  const id = newUlid(now.getTime());
  const outcome = await repo.reserve(
    {
      id,
      accountId: project.account_id,
      projectSlug: project.slug,
      uploaderUserId: uploaderOf(c),
      ...input,
      at: now.toISOString(),
    },
    budgetOf(c.env, 'writes', now),
    environmentMaxBytesOf(c.env),
  );
  switch (outcome.kind) {
    case 'replay':
      return replayOf(c, outcome.record, input);
    case 'budget':
      return budgetSpent(c, now);
    case 'parent':
      return attachmentInvalid(
        c,
        'parentId',
        'Key frames belong to a ready video you uploaded to this project',
      );
    case 'frames':
      return problem(c, {
        type: 'attachment-frame-invalid',
        title: 'This video has all its frames',
        status: 409,
      });
    case 'hourly':
      return problem(c, {
        type: 'attachment-rate',
        title: 'Too many uploads this hour',
        status: 429,
        retryAfter: Math.max(1, Math.ceil((Date.parse(outcome.retryAt) - now.getTime()) / 1000)),
      });
    case 'account-full':
      return quotaFull(c, 'account', outcome.usedBytes, outcome.maxBytes);
    case 'environment-full':
      return quotaFull(c, 'environment', outcome.usedBytes, outcome.maxBytes);
    case 'reserved':
      break;
  }
  const key = attachmentObjectKeyOf(project.account_id, id);
  try {
    const upload = await files.createMultipartUpload(key, {
      httpMetadata: { contentType: 'application/octet-stream' },
    });
    await repo.setUploadId(id, upload.uploadId);
  } catch (error: unknown) {
    // The reservation must not hold bytes for an upload that never started; the outbox has nothing to abort.
    await repo.discard(id, 'abandoned', new Date().toISOString());
    return storageFailed(c, 'create', error);
  }
  const record = await repo.findOwn(project.slug, id, uploaderOf(c));
  if (record === null) {
    return attachmentNotFound(c);
  }
  c.get('logger').info('attachment upload started', {
    slug: project.slug,
    attachment: id,
    sizeBytes: input.sizeBytes,
  });
  c.header('Cache-Control', 'no-store');
  return c.json(uploadDtoOf(record), 201);
}

async function completeUpload(c: Context, files: R2Bucket, record: AttachmentRecord): Promise<Response> {
  const input = checkCompleteAttachmentInput(await jsonBody(c), attachmentPartCountOf(record.sizeBytes));
  if (!input.ok) {
    return attachmentInvalid(c, input.field, input.detail);
  }
  const repo = new AttachmentsRepo(c.env.DB);
  const now = new Date();
  if (
    !(await repo.takeCompletion(
      record.projectSlug,
      record.id,
      record.uploaderUserId,
      record.accountId,
      budgetOf(c.env, 'writes', now),
    ))
  ) {
    const current = await repo.findOwn(record.projectSlug, record.id, record.uploaderUserId);
    return current?.state === 'uploading' ? budgetSpent(c, now) : attachmentNotFound(c);
  }
  const key = attachmentObjectKeyOf(record.accountId, record.id);
  let stored: R2Object | null;
  try {
    stored = await files
      .resumeMultipartUpload(key, record.uploadId ?? '')
      .complete([...input.value.parts.map((part) => ({ partNumber: part.n, etag: part.etag }))]);
  } catch (error: unknown) {
    c.get('logger').warn('attachment complete refused', {
      attachment: record.id,
      error: error instanceof Error ? error.name : 'unknown',
    });
    // R2 completes an upload once. An earlier attempt that stopped after that step left the whole object behind, and
    // this retry carries on from it instead of losing the upload.
    try {
      stored = await files.head(key);
    } catch (headError: unknown) {
      return storageFailed(c, 'complete', headError);
    }
    if (stored === null) {
      return attachmentInvalid(
        c,
        'parts',
        'The parts do not make the file; send each part again or start over',
      );
    }
  }
  const at = new Date().toISOString();
  if (stored.size !== record.sizeBytes) {
    await repo.discard(record.id, 'abandoned', at);
    return problem(c, {
      type: 'attachment-size-mismatch',
      title: 'The file is not the size it declared',
      status: 422,
    });
  }
  let head: Uint8Array;
  try {
    const object = await files.get(key, { range: { offset: 0, length: ATTACHMENT_SNIFF_BYTES } });
    head = object === null ? new Uint8Array() : new Uint8Array(await object.arrayBuffer());
  } catch (error: unknown) {
    return storageFailed(c, 'sniff', error);
  }
  const sniffed = sniffFile(head);
  if (record.parentId !== null && sniffed.kind !== 'image') {
    await repo.discard(record.id, 'abandoned', at);
    return problem(c, {
      type: 'attachment-frame-invalid',
      title: 'A key frame must be an image',
      status: 422,
    });
  }
  if (!(await repo.markReady(record.id, sniffed.mediaType, sniffed.kind, at))) {
    const current = await repo.findOwn(record.projectSlug, record.id, record.uploaderUserId);
    if (current?.state !== 'ready') {
      return attachmentNotFound(c);
    }
    c.header('Cache-Control', 'no-store');
    return c.json(attachmentDtoOf(current));
  }
  const ready = await repo.findOwn(record.projectSlug, record.id, record.uploaderUserId);
  if (ready === null) {
    return attachmentNotFound(c);
  }
  c.get('logger').info('attachment ready', { attachment: record.id, kind: sniffed.kind });
  c.header('Cache-Control', 'no-store');
  return c.json(attachmentDtoOf(ready));
}
