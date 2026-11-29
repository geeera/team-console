import { PUSH_LANGUAGES, type RunnerScopeServingTrigger } from '@shared/contracts';
import { newUlid, type Logger } from '@worker/core';
import {
  AccountNoticesRepo,
  AccountPushSendsRepo,
  AccountsRepo,
  PushSubscriptionsRepo,
  accountNoticeStatement,
  type NewAccountNotice,
  type PushSubscriptionRow,
} from '@worker/db';
import {
  noticeDigestNotification,
  pushStoreOver,
  runnerScopeNotification,
  type PushNotification,
  type PushSendOptions,
  type PushSendResult,
  type PushSender,
} from '@worker/push';

/**
 * The notice service of #793 (architect note "Trigger points", "Dedup / idempotency", "Failure handling"): the one
 * place a trigger writes an `account_notices` row and nudges the account's owners by push. The row is the record; the
 * push is best-effort, runs after the response and never fails the request. Called from the project registry's create
 * and the team-config save; the enrol/re-scope trigger of follow-up 8a reuses it.
 */

/**
 * The most devices one push fans out to (security pass "Abuse and spam limits"): owners × 10 devices each stays well
 * inside a Worker's subrequest budget for a handful of owners; past this the rest see the notice in the console only.
 */
export const NOTICE_PUSH_DEVICES_MAX = 50;

/**
 * How many devices one fan-out delivers to at once, and how long the whole fan-out may run. It runs inside
 * `ctx.waitUntil` (30 s after the response): 50 devices one at a time, each allowed its 10 s timeout, could outrun
 * that, and a push service that stalls would then take the rest of the queue with it. Six at once over a 20 s
 * deadline keeps the worst case inside the budget; a device not reached by then is logged as skipped and its owner
 * has the notice in the console all the same.
 */
export const NOTICE_PUSH_CONCURRENCY = 6;
export const NOTICE_PUSH_DEADLINE_MS = 20_000;

/** The most accounts one Cron sweep sends a digest to; whatever is left waits for the next sweep (5 minutes). */
export const NOTICE_DIGESTS_PER_SWEEP = 10;

export interface NoticeSweepDeps {
  readonly db: D1Database;
  readonly logger: Logger;
  /**
   * Built only when there is a push to send (`configuredPushSender` of @worker/push): a missing VAPID key is logged by
   * name once per push, not per request, and the notice is written all the same.
   */
  readonly sender: () => PushSender | null;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
}

export interface NoticeDeps extends NoticeSweepDeps {
  /** Runs the fan-out after the response (`ctx.waitUntil`). */
  readonly waitUntil: (task: Promise<unknown>) => void;
}

export interface RunnerScopeNoticeInput {
  readonly accountId: string;
  readonly projectSlug: string;
  /** What the owner calls the project: the push body's one piece of content (decision 5a); cleaned by the sender. */
  readonly projectName: string;
  readonly trigger: RunnerScopeServingTrigger;
  readonly runnerCount: number;
  /** `created:<slug>` or `subscription:<slug>:<revision>`: one event, one row, however often the request is replayed. */
  readonly dedupeKey: string;
  /** ISO 8601 UTC, the event's time (the audit row's `at`). */
  readonly at: string;
  /**
   * Statements that land in the same D1 transaction as the notice, before it — the audit row, so audit and notice
   * cannot diverge. Should the notice fail, these are run again on their own: the audit row is the compliance record.
   */
  readonly alongside?: readonly D1PreparedStatement[];
}

export type RunnerScopeNoticeOutcome =
  /** A new notice (its batch committed, even if D1 reported an error); its push is on its way after the response. */
  | 'noticed'
  /** A notice with this dedupe key exists in the account (a replay): nothing written, nothing pushed. */
  | 'duplicate'
  /** The notice could not be written; logged, and `alongside` was still written. The request goes on. */
  | 'not-written';

interface StoredNotice {
  readonly id: string;
  readonly accountId: string;
  readonly projectName: string;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * Whether this notice — by its fresh id, so an older notice with the same dedupe key can never stand in for it — is
 * in D1 after a batch that reported an error. A lookup that fails itself reads as "not committed" (logged by name):
 * the audit row is then written on its own, as before, which risks a duplicate audit row only when D1 is failing
 * reads and writes alike.
 */
async function noticeCommitted(deps: NoticeSweepDeps, notice: NewAccountNotice): Promise<boolean> {
  try {
    return await new AccountNoticesRepo(deps.db).exists(notice.id);
  } catch (error: unknown) {
    deps.logger.error('account notice commit check failed', { error: errorName(error) });
    return false;
  }
}

/**
 * Writes the notice (dedupe on `(account_id, dedupe_key)`) in one transaction with `alongside`, and when a row was
 * actually inserted schedules the push to the account's owners. Never throws for the notice's sake: a failure is
 * logged by error name and `alongside` is written on its own, so the request answers as it would have without #793.
 */
export async function noticeOwnersOfRunnerScope(
  deps: NoticeDeps,
  input: RunnerScopeNoticeInput,
): Promise<RunnerScopeNoticeOutcome> {
  const alongside = input.alongside ?? [];
  const notice: NewAccountNotice = {
    id: newUlid(deps.now()),
    accountId: input.accountId,
    kind: 'runner.scope_serving',
    dedupeKey: input.dedupeKey,
    payload: { projectSlug: input.projectSlug, trigger: input.trigger, runnerCount: input.runnerCount },
    at: input.at,
  };
  let inserted: boolean;
  try {
    const results = await deps.db.batch([...alongside, accountNoticeStatement(deps.db, notice)]);
    inserted = results[alongside.length]?.meta.changes === 1;
  } catch (error: unknown) {
    // D1 can commit a batch and still answer the request with an error. The new notice's own row is the witness: with
    // it in place the audit row landed too, and writing `alongside` again would be a second `project.created` for one
    // event. The row is new, so its owners are nudged as for any other inserted notice.
    if (await noticeCommitted(deps, notice)) {
      deps.logger.warn('account notice batch committed despite error', {
        error: errorName(error),
        trigger: input.trigger,
        slug: input.projectSlug,
      });
      deps.waitUntil(
        pushAccountNotice(deps, {
          id: notice.id,
          accountId: input.accountId,
          projectName: input.projectName,
        }),
      );
      return 'noticed';
    }
    deps.logger.error('account notice not written', {
      error: errorName(error),
      trigger: input.trigger,
      slug: input.projectSlug,
    });
    if (alongside.length > 0) {
      await deps.db.batch([...alongside]);
    }
    return 'not-written';
  }
  if (!inserted) {
    deps.logger.info('account notice replayed', { trigger: input.trigger, slug: input.projectSlug });
    return 'duplicate';
  }
  deps.logger.info('account notice written', { trigger: input.trigger, slug: input.projectSlug });
  deps.waitUntil(
    pushAccountNotice(deps, { id: notice.id, accountId: input.accountId, projectName: input.projectName }),
  );
  return 'noticed';
}

/**
 * The push of one stored notice to its recipients' devices: the owners the list would show it to (the same rule as
 * the reads, `AccountNoticesRepo.recipientsOf`), their devices only, each in its own language. Counted against the
 * account's cap first; past it the notice stays in the console and the Cron's digest names it later. Every failure is
 * logged by error name and swallowed here, on purpose: this runs after the response and has nothing to fail.
 */
export async function pushAccountNotice(deps: NoticeSweepDeps, notice: StoredNotice): Promise<void> {
  try {
    const recipients = await new AccountNoticesRepo(deps.db).recipientsOf(notice.id);
    const devices = await new PushSubscriptionsRepo(deps.db).listForUsers(recipients);
    if (devices.length === 0) {
      deps.logger.info('account notice push skipped', {
        reason: 'no-devices',
        recipients: recipients.length,
      });
      return;
    }
    const sender = deps.sender();
    if (sender === null) {
      // `configuredPushSender` has logged which setting is unusable.
      return;
    }
    const claim = await new AccountPushSendsRepo(deps.db).claim(notice.accountId, deps.now());
    if (!claim.admitted) {
      deps.logger.info('account notice push held for digest', { attempts: claim.attempts });
      return;
    }
    await fanOut(
      deps,
      sender,
      devices,
      (language) => runnerScopeNotification({ language, projectName: notice.projectName }),
      { topic: notice.id },
    );
  } catch (error: unknown) {
    deps.logger.error('account notice push failed', { error: errorName(error) });
  }
}

/**
 * The Cron's half of the spam cap (decision 6a): for every account owed a digest — the overflow of an hour that has
 * closed — one push to its current owners naming the count. Taken and cleared in one transaction, so a digest goes
 * once; a push that then fails is not retried (decision 7a: the unread notices are the guarantee). Returns how many
 * digests were sent to at least one device.
 */
export async function pushNoticeDigests(deps: NoticeSweepDeps): Promise<number> {
  const sends = new AccountPushSendsRepo(deps.db);
  if (!(await sends.hasDigestsDue(deps.now()))) {
    return 0;
  }
  // Before taking: an environment without push keeps its digests owed rather than dropping them, and logs once.
  const sender = deps.sender();
  if (sender === null) {
    return 0;
  }
  const due = await sends.takeDigests(deps.now(), NOTICE_DIGESTS_PER_SWEEP);
  const accounts = new AccountsRepo(deps.db);
  const subscriptions = new PushSubscriptionsRepo(deps.db);
  let sent = 0;
  for (const digest of due) {
    try {
      const devices = await subscriptions.listForUsers(await accounts.ownerIdsOf(digest.accountId));
      if (devices.length === 0) {
        continue;
      }
      const result = await fanOut(
        deps,
        sender,
        devices,
        (language) => noticeDigestNotification(language, digest.count),
        // One pending digest per account per device: a newer one replaces an undelivered older one.
        { topic: `d-${digest.accountId}` },
      );
      if (result.sent > 0) {
        sent += 1;
      }
    } catch (error: unknown) {
      deps.logger.error('account notice digest failed', { error: errorName(error) });
    }
  }
  return sent;
}

/**
 * Sends `messageOf(language)` to each device in its own language, at most `NOTICE_PUSH_DEVICES_MAX` devices in all,
 * `NOTICE_PUSH_CONCURRENCY` at a time and all inside one `NOTICE_PUSH_DEADLINE_MS` deadline shared by both language
 * groups; the sender's delivery loop (pruning, failure counts, the environment prefix) is reused over a view of the
 * store.
 */
async function fanOut(
  deps: NoticeSweepDeps,
  sender: PushSender,
  devices: readonly PushSubscriptionRow[],
  messageOf: (language: PushSubscriptionRow['language']) => PushNotification,
  options: Pick<PushSendOptions, 'topic'>,
): Promise<PushSendResult> {
  const capped = devices.slice(0, NOTICE_PUSH_DEVICES_MAX);
  if (capped.length < devices.length) {
    deps.logger.warn('account notice push fan-out capped', {
      devices: devices.length,
      skipped: devices.length - capped.length,
    });
  }
  const store = new PushSubscriptionsRepo(deps.db);
  const totals = { sent: 0, pruned: 0, failed: 0 };
  // One deadline for the whole fan-out: the second language group gets what the first left of it.
  const deadlineAt = deps.now() + NOTICE_PUSH_DEADLINE_MS;
  for (const language of PUSH_LANGUAGES) {
    const group = capped.filter((device) => device.language === language);
    if (group.length === 0) {
      continue;
    }
    const bounded: PushSendOptions = {
      ...options,
      concurrency: NOTICE_PUSH_CONCURRENCY,
      deadlineMs: Math.max(0, deadlineAt - deps.now()),
    };
    const result = await sender.sendToAll(
      pushStoreOver(store, () => Promise.resolve(group)),
      messageOf(language),
      bounded,
    );
    totals.sent += result.sent;
    totals.pruned += result.pruned;
    totals.failed += result.failed;
  }
  return totals;
}
