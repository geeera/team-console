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

/** The most notices one list answers; the badge shows "9+" and the list is a short inbox, not a log. */
export const ACCOUNT_NOTICES_LIST_MAX = 100;

/**
 * A notice as `GET /api/v1/notices` answers it to one recipient (#793 slice 4): the fixed shape and nothing more —
 * no dedupe key, no runner names (the console links to the account's audit log for those). `readAt` is this user's
 * own mark, `null` while unread; another owner's reading never shows here.
 */
export interface AccountNoticeDto {
  readonly id: string;
  readonly accountId: string;
  readonly kind: AccountNoticeKind;
  readonly payload: AccountNoticePayload;
  readonly createdAt: string;
  readonly readAt: string | null;
}

/** The recipient's inbox: unread first, then newest, at most `ACCOUNT_NOTICES_LIST_MAX`; `unreadCount` is the badge. */
export interface AccountNoticeListDto {
  readonly notices: readonly AccountNoticeDto[];
  readonly unreadCount: number;
}

/** `POST /api/v1/notices/read-all`: how many notices this call marked (a replay marks none). */
export interface AccountNoticesReadAllDto {
  readonly marked: number;
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isAccountNoticeDto(value: unknown): value is AccountNoticeDto {
  if (!isRecord(value) || !isAccountNoticeKind(value['kind'])) {
    return false;
  }
  return (
    typeof value['id'] === 'string' &&
    ULID.test(value['id']) &&
    typeof value['accountId'] === 'string' &&
    ULID.test(value['accountId']) &&
    isAccountNoticePayload(value['kind'], value['payload']) &&
    typeof value['createdAt'] === 'string' &&
    (value['readAt'] === null || typeof value['readAt'] === 'string')
  );
}

export function isAccountNoticeListDto(value: unknown): value is AccountNoticeListDto {
  return (
    isRecord(value) &&
    Array.isArray(value['notices']) &&
    value['notices'].every(isAccountNoticeDto) &&
    isCount(value['unreadCount'])
  );
}

export function isAccountNoticesReadAllDto(value: unknown): value is AccountNoticesReadAllDto {
  return isRecord(value) && isCount(value['marked']);
}
