import { isValidSlug } from './project-slug';

/**
 * Per-account owner notices (#793, architect note "Data model"; migration 0050). A notice is the durable record of
 * something every owner of an account must be told; push is a nudge towards it, never the record itself. Recipients
 * are derived at read time (the account's owners who joined before the notice), never stored.
 */

export const ACCOUNT_NOTICE_KINDS = ['runner.scope_serving'] as const;
export type AccountNoticeKind = (typeof ACCOUNT_NOTICE_KINDS)[number];

export function isAccountNoticeKind(value: unknown): value is AccountNoticeKind {
  return (ACCOUNT_NOTICE_KINDS as readonly unknown[]).includes(value);
}

/** What made an `all`-scope runner start serving the project (#775 R-SCOPE-2). */
export const RUNNER_SCOPE_SERVING_TRIGGERS = ['created', 'subscription'] as const;
export type RunnerScopeServingTrigger = (typeof RUNNER_SCOPE_SERVING_TRIGGERS)[number];

/**
 * The payload of `runner.scope_serving`: the project and how many account-wide runners now serve it. Runner names and
 * ids stay in the audit row the notice links to (data minimisation, security pass on #793).
 */
export interface RunnerScopeServingPayload {
  readonly projectSlug: string;
  readonly trigger: RunnerScopeServingTrigger;
  readonly runnerCount: number;
}

export type AccountNoticePayload = RunnerScopeServingPayload;

/** The schema CHECKs the same bound; `RUNNER_ALLOWED_PROJECTS_MAX`-sized accounts never come near it. */
export const ACCOUNT_NOTICE_RUNNER_COUNT_MAX = 10_000;

/** `account_notices.dedupe_key`: `created:<slug>` or `subscription:<slug>:<revision>` (architect note "Dedup"). */
export const ACCOUNT_NOTICE_DEDUPE_KEY_MAX_LENGTH = 255;
const DEDUPE_KEY = /^[a-z0-9][a-z0-9:._-]*$/;

export function isAccountNoticeDedupeKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= ACCOUNT_NOTICE_DEDUPE_KEY_MAX_LENGTH &&
    DEDUPE_KEY.test(value)
  );
}

/** Notices older than this are pruned by the api Worker's Cron (architect note "Retention"). */
export const ACCOUNT_NOTICE_RETENTION_DAYS = 90;

/**
 * The spam cap of notice pushes (security pass "Abuse and spam limits", decision 6a; migration 0051): at most this
 * many pushes per account per window. A notice past the cap is stored and shown all the same; the overflow is pushed
 * later as one digest. The console's grouping of a burst covers the in-app side.
 */
export const ACCOUNT_NOTICE_PUSH_PER_WINDOW = 5;
export const ACCOUNT_NOTICE_PUSH_WINDOW_MS = 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The fixed shape a notice payload is validated against on write (security pass "Data minimisation"): exactly these
 * three keys, a real project slug, a known trigger and a positive bounded integer. Anything else is refused before
 * it reaches D1, where the column's CHECK is the second fence.
 */
export function isRunnerScopeServingPayload(value: unknown): value is RunnerScopeServingPayload {
  if (!isRecord(value) || Object.keys(value).length !== 3) {
    return false;
  }
  const { projectSlug, trigger, runnerCount } = value;
  return (
    typeof projectSlug === 'string' &&
    isValidSlug(projectSlug) &&
    (RUNNER_SCOPE_SERVING_TRIGGERS as readonly unknown[]).includes(trigger) &&
    typeof runnerCount === 'number' &&
    Number.isInteger(runnerCount) &&
    runnerCount >= 1 &&
    runnerCount <= ACCOUNT_NOTICE_RUNNER_COUNT_MAX
  );
}

export function isAccountNoticePayload(
  kind: AccountNoticeKind,
  value: unknown,
): value is AccountNoticePayload {
  switch (kind) {
    case 'runner.scope_serving':
      return isRunnerScopeServingPayload(value);
  }
}
