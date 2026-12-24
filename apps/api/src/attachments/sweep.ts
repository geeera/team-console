import type { Logger } from '@worker/core';
import { AttachmentsRepo } from '@worker/db';
import type { ApiEnv } from '../env';
import { utcDayOf } from './attachment-http';

/** Outbox entries per tick: each costs at most two free R2 calls and two D1 writes. */
export const ATTACHMENT_PURGES_PER_TICK = 20;
/** Rows each retention pass examines per tick (files, or holders for expiry); the rest wait for the next one. */
export const ATTACHMENT_RETENTION_PER_TICK = 200;
/**
 * Files one expiry run retires over all its passes. Hourly that is at most 7,200 a day in an environment, about 11
 * times what production's write budget lets in, and under 30,000 of D1's rows written a day (ADR 0016 "Limits").
 */
export const ATTACHMENT_EXPIRED_FILES_PER_RUN = 300;
/** The UTC hour of the daily expiry pass. */
export const ATTACHMENT_EXPIRY_HOUR = 3;
/** From this many failed attempts an entry is logged as an error on every further failure (threat model F17). */
export const ATTACHMENT_PURGE_ALARM_ATTEMPTS = 5;

/** R2's answer to aborting an upload that is already completed or aborted (`NoSuchUpload`, code 10024). */
function isNoSuchUpload(error: unknown): boolean {
  return error instanceof Error && /NoSuchUpload|10024|does not exist/i.test(error.message);
}

/**
 * The Cron's part of files (#1555, ADR 0016 decision 9 and "Limits"). Every tick drains the purge outbox: abort the
 * unfinished upload, delete the object, then the entry; a failure counts an attempt and stays. Once an hour it moves
 * unfinished and unsent uploads to `deleted` (whose triggers fill the outbox) and drops counters no limit reads; once a
 * day it retires expired files, and a pass that ended full goes on every hour until it caught up (#1584). Each pass starts where the last stopped (threat model F20: no scan of the history). It never lists the bucket: the outbox names every object. Without the bucket it does nothing.
 */
export async function sweepAttachments(env: ApiEnv, now: Date, logger: Logger): Promise<void> {
  const files = env.FILES;
  if (files === undefined) {
    return;
  }
  const repo = new AttachmentsRepo(env.DB);
  if (now.getUTCMinutes() < 5) {
    const { abandoned } = await repo.sweepAbandoned(now, ATTACHMENT_RETENTION_PER_TICK);
    const { expired, holders, behind } = await repo.sweepExpired(now, ATTACHMENT_RETENTION_PER_TICK, {
      files: ATTACHMENT_EXPIRED_FILES_PER_RUN,
      onlyBehind: now.getUTCHours() !== ATTACHMENT_EXPIRY_HOUR,
    });
    if (abandoned + expired > 0) {
      logger.info('attachments retired', { abandoned, expired });
    }
    if (behind > 0) {
      logger.warn('attachment expiry behind', { passes: behind, holders, expired });
    }
    await repo.pruneCounters(utcDayOf(now));
  }
  const at = now.toISOString();
  for (const purge of await repo.duePurges(ATTACHMENT_PURGES_PER_TICK)) {
    try {
      if (purge.uploadId !== null) {
        try {
          await files.resumeMultipartUpload(purge.objectKey, purge.uploadId).abort();
        } catch (error: unknown) {
          if (!isNoSuchUpload(error)) {
            throw error;
          }
        }
      }
      await files.delete(purge.objectKey);
      await repo.purgeDone(purge.id);
    } catch (error: unknown) {
      const attempts = await repo.purgeFailed(purge.id, at);
      const fields = { purge: purge.id, attempts, error: error instanceof Error ? error.name : 'unknown' };
      if (attempts >= ATTACHMENT_PURGE_ALARM_ATTEMPTS) {
        logger.error('attachment purge failing', fields);
      } else {
        logger.warn('attachment purge failed', fields);
      }
    }
  }
}
