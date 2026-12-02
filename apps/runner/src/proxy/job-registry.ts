import { createHash, timingSafeEqual } from 'node:crypto';
import type { ReviewTargetDto } from '@shared/contracts';
import type { SigningKey } from '../jobs/role-keyring';
import type { ProxyJob } from './router';

/**
 * The jobs this runner launched and their tokens (ADR 0006 "Key agent and proxy"): the socket answers only a token
 * it finds here. Only a SHA-256 of each token is held, compared in constant time; a job is dropped at its finish so
 * its token stops working on the socket before the console refuses it too.
 *
 * Each entry also holds what the key agent judges a verdict by (#1104): the claim's `kind`, `role` and `review`
 * target, and — once the runner made it ready — the one role key that job may sign with. Nothing a job sends
 * changes these; they come from the claim and the runner alone.
 */

export interface RegisteredJob extends ProxyJob {
  readonly kind: string;
  readonly role: string;
  /** The claim's `JobDto.review`; null on any other kind, or a review claim that carried none. */
  readonly review: ReviewTargetDto | null;
}

/** What a `review` job signs with, attached after the claim once the key is live on the console. */
export interface ReviewSigning {
  readonly key: SigningKey;
  /** `owner/name` of the project's GitHub repository when the upstream URL names one; null when it cannot tell. */
  readonly repo: string | null;
}

export interface RegisteredEntry {
  readonly job: RegisteredJob;
  readonly signing: ReviewSigning | null;
}

interface Entry {
  readonly job: RegisteredJob;
  readonly tokenDigest: Buffer;
  signing: ReviewSigning | null;
}

const digestOf = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

export class JobRegistry {
  private readonly entries = new Map<string, Entry>();

  register(job: RegisteredJob, token: string): void {
    if (this.entries.has(job.id)) {
      throw new Error(`job ${job.id} is already registered`);
    }
    this.entries.set(job.id, {
      job: { id: job.id, projectSlug: job.projectSlug, kind: job.kind, role: job.role, review: job.review },
      tokenDigest: digestOf(token),
      signing: null,
    });
  }

  /** Gives a registered `review` job its role key; never replaces one, and refuses a key of another role. */
  attachSigning(jobId: string, signing: ReviewSigning): void {
    const entry = this.entries.get(jobId);
    if (entry === undefined) {
      throw new Error(`job ${jobId} is not registered`);
    }
    if (entry.signing !== null) {
      throw new Error(`job ${jobId} already has its role key`);
    }
    if (entry.job.kind !== 'review' || entry.job.review?.role !== signing.key.role) {
      throw new Error(`job ${jobId} may not sign as ${signing.key.role}`);
    }
    entry.signing = signing;
  }

  drop(jobId: string): void {
    this.entries.delete(jobId);
  }

  /** The job a presented token belongs to, or `null`. Every entry is compared, so the timing names no position. */
  jobOfToken(token: string): RegisteredJob | null {
    return this.entryOfToken(token)?.job ?? null;
  }

  /** The entry, its role key included, of a presented token, or `null`; compared like `jobOfToken`. */
  entryOfToken(token: string): RegisteredEntry | null {
    const presented = digestOf(token);
    let found: Entry | null = null;
    for (const entry of this.entries.values()) {
      if (timingSafeEqual(entry.tokenDigest, presented)) {
        found = entry;
      }
    }
    return found === null ? null : { job: found.job, signing: found.signing };
  }
}
