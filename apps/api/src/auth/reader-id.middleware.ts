import type { MiddlewareHandler } from 'hono';
import { READER_ID_HEADER } from '@shared/contracts';
import { sha256Hex, type WorkerHonoEnv } from '@worker/core';
import type { ApiEnv } from '../env';
import type { Identity } from './auth.types';

/** 128 bits: two people sharing an id would share the state kept under it. */
const READER_ID_HEX_LENGTH = 32;

/** The person behind the identity, or `null` for a job, a runner, an enrolment and the service token. */
function readerOf(identity: Identity): string | null {
  switch (identity.kind) {
    case 'user':
      // Only the Access door's owner has no user id, and an environment has one such owner.
      return identity.userId === null ? 'access-owner' : `user:${identity.userId}`;
    case 'local':
      return 'local';
    default:
      return null;
  }
}

/** A stored answer may be read later than it was made, so the id would not be current; only fresh answers carry it. */
function isStorable(cacheControl: string | null): boolean {
  // Without a value the api's own `no-store` default applies (`createWorkerApp`).
  return cacheControl !== null && !/\bno-store\b/i.test(cacheControl);
}

/** Names the reader on their answers (`READER_ID_HEADER`); mounted right after `authMiddleware`. */
export const readerIdMiddleware: MiddlewareHandler<WorkerHonoEnv<ApiEnv>> = async (c, next) => {
  await next();
  const reader = readerOf(c.get('identity'));
  if (reader === null || isStorable(c.res.headers.get('Cache-Control'))) {
    return;
  }
  const digest = await sha256Hex(`tc-reader-v1:${reader}`);
  c.header(READER_ID_HEADER, digest.slice(0, READER_ID_HEX_LENGTH));
};
