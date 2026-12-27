import { problem, type WorkerContext } from '@worker/core';
import { AttachmentsRepo, type AttachmentLinker } from '@worker/db';
import type { ApiEnv } from '../env';
import { filesOf, linkerOf } from './attachment-http';

/** "Who links a file" (ADR 0016) for the write batches: the link route, a new item, a new comment, a chat message. */

type Context = WorkerContext<ApiEnv>;

/** 404 for an id the linker cannot read, 409 for one it reads but may not link; `null` when every id links. */
export async function linkProblemOf(
  c: Context,
  repo: AttachmentsRepo,
  projectSlug: string,
  ids: readonly string[],
  linker: AttachmentLinker,
): Promise<Response | null> {
  const standing = await repo.linkability(projectSlug, ids, linker);
  if (standing.some((entry) => !entry.readable)) {
    return problem(c, { type: 'attachment-not-found', title: 'File not found', status: 404 });
  }
  if (standing.some((entry) => !entry.linkable)) {
    return problem(c, {
      type: 'attachment-not-linkable',
      title: 'This file cannot be linked here',
      status: 409,
      detail: 'Only a sent file, or your own uploaded one, links to this project’s items',
    });
  }
  return null;
}

/**
 * The files a new item, comment or chat message carries (`attachments`), judged before its batch: a job never sends the member
 * (403 `attachment-link-role`, threat model F3: it links only through `POST items/:key/attachments`, as `pm`); files
 * must be on here; every id must link for the owner. An empty list when the member is absent, so a request without it
 * answers exactly as before.
 */
export async function messageAttachmentsOf(
  c: Context,
  projectSlug: string,
  ids: readonly string[] | undefined,
): Promise<readonly string[] | Response> {
  if (ids === undefined) {
    return [];
  }
  if (c.get('identity').kind === 'job') {
    c.get('logger').warn('attachment link refused', { type: 'attachment-link-role' });
    return problem(c, {
      type: 'attachment-link-role',
      title: 'Forbidden',
      status: 403,
      detail: 'A job links files only through the item’s attachments route, as the PM',
    });
  }
  const files = filesOf(c);
  if (files instanceof Response) {
    return files;
  }
  const refusal = await linkProblemOf(c, new AttachmentsRepo(c.env.DB), projectSlug, ids, linkerOf(c));
  return refusal ?? ids;
}

/** The 409 for a file that stopped being linkable between the check and the batch (0071's trigger refused it). */
export function linkRaceProblem(c: Context): Response {
  return problem(c, {
    type: 'attachment-not-linkable',
    title: 'This file cannot be linked here',
    status: 409,
    detail: 'The file changed while the request ran; reload and try again',
  });
}
