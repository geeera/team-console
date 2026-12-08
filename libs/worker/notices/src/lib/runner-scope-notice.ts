import {
  ACCOUNT_NOTICE_PROJECTS_MAX,
  PUSH_LANGUAGES,
  type PushLanguage,
  type RunnerScopeServingTrigger,
  type RunnerScopeWidenedTrigger,
} from '@shared/contracts';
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
  runnerWidenedNotification,
  type PushNotification,
  type PushSendOptions,
  type PushSendResult,
  type PushSender,
} from '@worker/push';

/**
 * The notice service of #793 (architect note "Trigger points", "Dedup / idempotency", "Failure handling"): the one
 * place a trigger writes an `account_notices` row and nudges the account's owners by push. The row is the record; the
 * push is best-effort, runs after the response and never fails the request. Called from the project registry's create
 * and the team-config save (`noticeOwnersOfRunnerScope`), and from a runner's enrolment and re-scope to `all`
 * (`noticeOwnersOfWidenedRunner`, #1085, follow-up 8a): both go through the one writer below, so dedupe, the push to
 * the recipients, the cap and its digest are the same for every kind.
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

/** A runner that now serves every project of the account (#1085), and the projects that came with it. */
export interface WidenedRunnerNoticeInput {
  readonly accountId: string;
  /** Only for the dedupe key: the notice itself never names the runner (data minimisation). */
  readonly runnerId: string;
  readonly trigger: RunnerScopeWidenedTrigger;
  /** Every project the runner started serving, `name` what the owner calls it (the push names the first). */
  readonly projects: readonly { readonly slug: string; readonly name: string }[];
  /** ISO 8601 UTC, the event's time (the audit row's `at`); for a re-scope also the dedupe key's discriminator. */
  readonly at: string;
  readonly alongside?: readonly D1PreparedStatement[];
}

/** A stored notice and the push that tells of it, in each device's language. */
interface StoredNotice {
  readonly id: string;
  readonly accountId: string;
  readonly message: (language: PushLanguage) => PushNotification;
}

/** One notice to write, its push, and what its log lines say about it (never a name, only kind and slug or count). */
interface NoticeWrite {
  readonly notice: NewAccountNotice;
  readonly message: (language: PushLanguage) => PushNotification;
  readonly logFields: Readonly<Record<string, string | number>>;
  readonly alongside: readonly D1PreparedStatement[];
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
 * The notice of #793: an `all`-scope runner serves a new or newly-subscription project. See `writeNotice`.
 */
export async function noticeOwnersOfRunnerScope(
  deps: NoticeDeps,
  input: RunnerScopeNoticeInput,
): Promise<RunnerScopeNoticeOutcome> {
  return writeNotice(deps, {
    notice: {
      id: newUlid(deps.now()),
      accountId: input.accountId,
      kind: 'runner.scope_serving',
      dedupeKey: input.dedupeKey,
      payload: { projectSlug: input.projectSlug, trigger: input.trigger, runnerCount: input.runnerCount },
      at: input.at,
    },
    message: (language) => runnerScopeNotification({ language, projectName: input.projectName }),
    logFields: { trigger: input.trigger, slug: input.projectSlug },
    alongside: input.alongside ?? [],
  });
}

/**
 * The notice of #1085: a runner enrolled with `all`, or re-scoped to it, now serves these existing projects. One
 * notice per event — `enrolled:<runner>` (a runner enrols once) or `rescoped:<runner>:<epoch ms of at>` — listing the
 * first `ACCOUNT_NOTICE_PROJECTS_MAX` slugs in order and counting them all; the push names the first project and how
 * many more. The caller passes at least one project. See `writeNotice`.
 */
export async function noticeOwnersOfWidenedRunner(
  deps: NoticeDeps,
  input: WidenedRunnerNoticeInput,
): Promise<RunnerScopeNoticeOutcome> {
  const projects = [...new Map(input.projects.map((project) => [project.slug, project])).values()].sort(
    (a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0),
  );
  const runner = input.runnerId.toLowerCase();
  const dedupeKey =
    input.trigger === 'enrolled'
      ? `enrolled:${runner}`
      : `rescoped:${runner}:${String(Date.parse(input.at))}`;
  const first = projects[0];
  return writeNotice(deps, {
    notice: {
      id: newUlid(deps.now()),
      accountId: input.accountId,
      kind: 'runner.scope_widened',
      dedupeKey,
      payload: {
        trigger: input.trigger,
        projectSlugs: projects.slice(0, ACCOUNT_NOTICE_PROJECTS_MAX).map((project) => project.slug),
        projectCount: projects.length,
      },
      at: input.at,
    },
    message: (language) =>
      runnerWidenedNotification({
        language,
        projectName: first?.name ?? '',
        moreProjects: Math.max(0, projects.length - 1),
      }),
    logFields: { trigger: input.trigger, projects: projects.length },
    alongside: input.alongside ?? [],
  });
}

/**
 * Writes the notice (dedupe on `(account_id, dedupe_key)`) in one transaction with `alongside`, and when a row was
 * actually inserted schedules the push to the account's owners. Never throws for the notice's sake: a failure (a
 * payload off its fixed shape included) is logged by error name and `alongside` is written on its own, so the request
 * answers as it would have without the notice.
 */
async function writeNotice(deps: NoticeDeps, write: NoticeWrite): Promise<RunnerScopeNoticeOutcome> {
  const { notice, alongside, logFields } = write;
  const stored: StoredNotice = { id: notice.id, accountId: notice.accountId, message: write.message };
  let inserted: boolean;
  try {
    const results = await deps.db.batch([...alongside, accountNoticeStatement(deps.db, notice)]);
    inserted = results[alongside.length]?.meta.changes === 1;
  } catch (error: unknown) {
    // D1 can commit a batch and still answer the request with an error. The new notice's own row is the witness: with
    // it in place the audit row landed too, and writing `alongside` again would be a second audit row for one event.
    // The row is new, so its owners are nudged as for any other inserted notice.
    if (await noticeCommitted(deps, notice)) {
      deps.logger.warn('account notice batch committed despite error', {
        error: errorName(error),
        ...logFields,
      });
      deps.waitUntil(pushAccountNotice(deps, stored));
      return 'noticed';
    }
    deps.logger.error('account notice not written', { error: errorName(error), ...logFields });
    if (alongside.length > 0) {
      await deps.db.batch([...alongside]);
    }
    return 'not-written';
  }
  if (!inserted) {
    deps.logger.info('account notice replayed', logFields);
    return 'duplicate';
  }
  deps.logger.info('account notice written', logFields);
  deps.waitUntil(pushAccountNotice(deps, stored));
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
    await fanOut(deps, sender, devices, notice.message, { topic: notice.id });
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
