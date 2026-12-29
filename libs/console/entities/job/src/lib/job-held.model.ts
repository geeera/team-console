import type { JobDto, JobHeldDto } from '@shared/contracts';

/** Router commands of the account's «Лимиты» page (#1326 S2), where the owner's «Подробнее» leads. */
export const LIMITS_PAGE_ROUTE: readonly string[] = ['/limits'];

/**
 * A held job's line (#1326 UX §6.1) before translation: the key, the count a plural key takes, the runner a
 * `runner-cap` names and the reset a `limit-reset` gives. The server already stripped what the reader may not see
 * (runner and policy number for anyone but the account owner); this only words what arrived.
 */
export interface JobHeldText {
  readonly key: string;
  /** For a plural key (`translocoPlural`); `null` for a plain one. */
  readonly count: number | null;
  readonly runner: string | null;
  /** The reset instant, formatted by the caller in the reader's time zone. */
  readonly until: string | null;
}

/** Same calendar day in the reader's time zone. */
function isSameLocalDay(instant: string, nowMs: number): boolean {
  const date = new Date(instant);
  return !Number.isNaN(date.getTime()) && date.toDateString() === new Date(nowMs).toDateString();
}

/**
 * The line for `held`. `runnerName` names `held.runnerId` (the caller knows the account's runners); `nowMs` decides
 * between «в 18:00» and «11 декабря в 09:00». A number the server withheld falls back to «Ждёт свободного места».
 */
export function jobHeldLineOf(held: JobHeldDto, runnerName: string, nowMs: number): JobHeldText {
  const plain = (key: string): JobHeldText => ({ key, count: null, runner: null, until: null });
  switch (held.reason) {
    case 'account-stopped':
      return plain('jobs.hold.accountStopped');
    case 'limit-reset':
      if (held.until === null) {
        return plain('jobs.hold.limitUnknown');
      }
      return {
        key: isSameLocalDay(held.until, nowMs) ? 'jobs.hold.limitReset' : 'jobs.hold.limitResetDay',
        count: null,
        runner: null,
        until: held.until,
      };
    case 'policy-cap':
      return held.cap === null
        ? plain('jobs.hold.slot')
        : { ...plain('jobs.hold.policyCap'), count: held.cap };
    case 'runner-cap':
      return held.cap === null || held.runnerId === null
        ? plain('jobs.hold.slot')
        : { ...plain('jobs.hold.runnerCap'), count: held.cap, runner: runnerName };
    case 'team-cap':
      return held.cap === null ? plain('jobs.hold.slot') : { ...plain('jobs.hold.teamCap'), count: held.cap };
    case 'plan-cap':
      return held.cap === null ? plain('jobs.hold.slot') : { ...plain('jobs.hold.planCap'), count: held.cap };
  }
}

/** The hold of a queued job, or `null` when it is not queued or nothing holds it. */
export function heldOf(job: JobDto): JobHeldDto | null {
  return job.state === 'queued' ? (job.held ?? null) : null;
}

/** The run view's summary line (UX §6.2.2): how many children wait for a limit reset, and the earliest reset. */
export interface LimitWaitSummary {
  readonly count: number;
  readonly until: string | null;
}

export function limitWaitSummaryOf(jobs: readonly JobDto[]): LimitWaitSummary | null {
  const waiting = jobs.flatMap((job) => {
    const held = heldOf(job);
    return held?.reason === 'limit-reset' ? [held] : [];
  });
  if (waiting.length === 0) {
    return null;
  }
  const known = waiting.flatMap((held) => (held.until === null ? [] : [held.until])).sort();
  return { count: waiting.length, until: known[0] ?? null };
}
