/**
 * Accounts are the tenant (ADR 0008 decisions 1, 3, 5 and 6; migration 0018): the vocabularies the migration's CHECK
 * constraints enforce, the entitlements seam and the read DTOs. No route serves these yet (T-2 does).
 */

/** Crockford base32, 26 characters: the shape of every `accounts.id` and `users.id`. */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function isUlid(value: unknown): value is string {
  return typeof value === 'string' && ULID.test(value);
}

/**
 * The owner's account and user rows, created by migration 0018 with these fixed ids (a migration cannot generate a
 * ULID). `accounts.slug = 'owner'` is reserved, so no one else can create it.
 */
export const OWNER_ACCOUNT_ID = '01M6YSNJ000000000000000001';
export const OWNER_ACCOUNT_SLUG = 'owner';
export const OWNER_USER_ID = '01M6YSNJ000000000000000002';

export const ACCOUNT_PLANS = ['free', 'team'] as const;
export type AccountPlan = (typeof ACCOUNT_PLANS)[number];
export const isAccountPlan = (value: unknown): value is AccountPlan =>
  (ACCOUNT_PLANS as readonly unknown[]).includes(value);

/** `owner` decides, `member` works (ADR 0008 owner decision 8); `admin` is "Not yet". */
export const MEMBER_ROLES = ['owner', 'member'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
export const isMemberRole = (value: unknown): value is MemberRole =>
  (MEMBER_ROLES as readonly unknown[]).includes(value);

export const IDENTITY_PROVIDERS = ['github', 'gitlab'] as const;
export type IdentityProvider = (typeof IDENTITY_PROVIDERS)[number];
export const isIdentityProvider = (value: unknown): value is IdentityProvider =>
  (IDENTITY_PROVIDERS as readonly unknown[]).includes(value);

/** `audit_events.actor_kind` (decision 5). `operator` and `system` rows may have no account. */
export const AUDIT_ACTOR_KINDS = ['user', 'job', 'runner', 'system', 'operator'] as const;
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number];
export const isAuditActorKind = (value: unknown): value is AuditActorKind =>
  (AUDIT_ACTOR_KINDS as readonly unknown[]).includes(value);

/**
 * Every action decision 5 audits. The SQL only checks the shape of `kind` (a CHECK list would need a rebuild of an
 * append-only table to grow), so this list is the vocabulary and `AuditRepo` takes nothing else.
 */
export const AUDIT_EVENT_KINDS = [
  'account.created',
  'auth.signed-in',
  'auth.signed-out',
  'auth.identity-linked',
  // #838 (migration 0042): the Access–GitHub link handed the owner's `access-owner` runners and projects to the user.
  'auth.access-actor-adopted',
  // #799 (migration 0048): the creators and enrollers filled in on rows from before 0036, counted by basis.
  'account.attribution-backfilled',
  'invite.created',
  'invite.accepted',
  'invite.revoked',
  'member.joined',
  'member.role-changed',
  'member.removed',
  'installation.linked',
  'installation.unlinked',
  'runner.enrolled',
  'runner.revoked',
  'runner.policy-changed',
  // 2-A (#467): the one-time code, allowed-projects changes and the detection rows of threat model C4.
  'enrolment-code.created',
  'runner.updated',
  // #775: the owner changed which projects a runner serves (`all` or a list); details hold the two scopes.
  'runner.scope-changed',
  'runner.suspect',
  // #827: the sole owner recorded themselves as the enroller of a runner from before `enrolled_by`.
  'runner.enroller-claimed',
  // The owner's runner management (#492): a suspect mark cleared, a pending code withdrawn.
  'runner.suspect-cleared',
  'enrolment-code.withdrawn',
  // #634: an enrolment intent of the owner's wizard — made, bound by a runner's key (with the bind's country), withdrawn.
  // The runner it becomes is `runner.enrolled` with `via: 'intent'`.
  'enrolment-intent.created',
  'enrolment-intent.bound',
  'enrolment-intent.withdrawn',
  // The runner's pause on a usage or rate limit (#571), and its lifting.
  'runner.paused',
  'runner.resumed',
  // #1059: a runner check an owner started, the runner's report, and the server's expiry (not picked up, lost, revoked).
  'runner.check-requested',
  'runner.check-finished',
  'runner.check-expired',
  'job.finished',
  // The owner's cancel of one job (#1039), and a console run started and ended (by Stop, `done`, or the step cap).
  'job.cancelled',
  'orchestration.started',
  'orchestration.stopped',
  // The owner's Continue of a run that waits for them, and a graceful stop begun (#1035).
  'orchestration.continued',
  'orchestration.stopping',
  // A limit failure the failure streak left out, backed by the runner's pause (#596).
  'job.streak-excluded',
  'team.paused',
  'team.resumed',
  // "Resume this month" (#684): the owner waived the month's budget; details name the month only.
  'team.budget-waived',
  'inference-key.set',
  'inference-key.rotated',
  'inference-key.deleted',
  'hosted.enabled',
  'hosted.disabled',
  'spend-cap.changed',
  'job.dispatched',
  'job.claimed',
  'cutover.switched',
  'cutover.rolled-back',
  'plan.changed',
  'entitlements.changed',
  // The owner's registry actions (T-2, #466).
  'project.created',
  'project.updated',
  'project.archived',
  // A team configuration revision (ADR 0009 d.7, #687): ids, revision numbers and changed paths only, never values.
  'team-config.changed',
  // #670: the owner switched how the project's jobs reach a runner (`pull` or `actions`).
  'project.dispatch-changed',
  // #1103: the owner switched which gate decides the project's merges (`github` or `console`).
  'project.gate-source-changed',
  // #1567: the owner's evidence for that switch.
  'project.gate-rehearsal-recorded',
  'project.gate-merge-confirmed',
  // #1037: the owner's schedule save (`schedule.enabled` when it switches on), the Team settings save switching it off (no consent on `subscription`), each
  // fire of a slot with its outcome.
  'schedule.changed',
  'schedule.enabled',
  'schedule.disabled',
  'schedule.fired',
  // #759 PR 4: the owner asked the console to open the runner-workflow pull request in the project's repository.
  // `attempted` is written before the write token is minted, then `opened` or `failed` (a fixed reason).
  'project.actions-workflow-pr-attempted',
  'project.actions-workflow-pr-opened',
  'project.actions-workflow-pr-failed',
  // #477: the owner's scrub of stored tracker text (an item's history, comments, asks, request reasons, or a sprint's
  // title and description). Details hold the item or sprint number, ids and field names, never text.
  'tracker.scrubbed',
  // #17: a PM chat message from the owner, a reply from the project's `chat` job, and a wake of that job. Details hold
  // the message and job ids and the cause, never text.
  'chat.sent',
  'chat.replied',
  'chat.woken',
  // #1553: a chat action proposed by the `chat` job, run (at once as Tier A, or on the owner's confirmation), confirmed
  // (`via: word|tap`), ended stale or dismissed. Details hold ids, enums, the item number and the matched work word
  // (from a closed list), never the PM's text.
  'chat.action-proposed',
  'chat.action-executed',
  'chat.action-confirmed',
  'chat.action-stale',
  'chat.action-dismissed',
  // #1555: an owner deleted a file, and a file was linked to an item through `POST …/items/:key/attachments`. Details
  // hold ids, sizes and enums, never a file name or object key.
  'attachment.deleted',
  'attachment.linked',
  // #1102 (2-C): a runner registered or rotated a role key, an owner revoked one, and a review job's signed verdict was
  // recorded. Details hold ids and enums only, never key material, a signature or the verdict's text.
  'runner.role-key-registered',
  'runner.role-key-rotated',
  'runner.role-key-revoked',
  'verdict.recorded',
  // #1171 (#780 S6): the owner saved or withdrew a design revision, and the `ui-designer` job answered one (applied
  // or a question). Details hold the revision id, the issue, counts and enums, never the owner's or the agent's text.
  'design-revision.created',
  'design-revision.withdrawn',
  'design-revision.answered',
  // #1326: the owner saved the account's limit policy (usage → sessions). Details hold the revision and the policy's
  // numbers and enums, never text.
  'limit-policy.changed',
  // #1327 S5: the owner marked a decision «Заменено» by a later one. Details hold the two entry ids (the earlier as
  // `decisionId`, the later as `supersededBy`); the target is the earlier entry's id.
  'decision.superseded',
  // #1445: the owner started (or resumed) and stopped a project's decision import. The target is the project slug;
  // a start's details hold `resumed` only, a stop's none.
  'decision-import.started',
  'decision-import.stopped',
  // #1559: an owner stopped all work of the account. Details hold the stop's id, and `again` for a repeated press that
  // cancelled jobs which had become live since.
  'account.stopped',
  // #1559: an owner resumed the work a stop held. Details hold the id of the stop it closed.
  'account.resumed',
  // #1559: the runner of a job a stop cancelled reported that the job ended. Details hold the stop's id, the job's kind
  // and project, and whether a cost came with it.
  'job.stop-reported',
  // #1371: a runner was handed a push token for its live `task` job, a token request ended without one (the failure
  // enum), and the runner reported what the token did. Details hold the token and job ids, the repository id, the
  // console-built branch, enums and commit ids, never the token.
  'job.push-token-minted',
  'job.push-token-withheld',
  'job.push-token-settled',
  // #1695: a runner was handed a read token for its own fetch, a request ended without one (the failure enum), and the
  // runner reported what the token did. Details hold ids and enums, never the token.
  'job.read-token-minted',
  'job.read-token-withheld',
  'job.read-token-settled',
] as const;
export type AuditEventKind = (typeof AUDIT_EVENT_KINDS)[number];
export const isAuditEventKind = (value: unknown): value is AuditEventKind =>
  (AUDIT_EVENT_KINDS as readonly unknown[]).includes(value);

/** UTF-8 bytes of one audit row's serialized `details`, after redaction; `audit_events` CHECKs the same bound. */
export const AUDIT_DETAILS_MAX_BYTES = 4096;
export const AUDIT_PAGE_MAX = 100;

/** What an account may use (decision 6). Every limit check reads it through `entitlementsOf`, never the JSON. */
export interface AccountEntitlements {
  readonly maxProjects: number;
  readonly maxMembers: number;
  readonly hostedRunner: boolean;
  readonly maxConcurrency: number;
  readonly spendCapUsdMonth: number;
}

/**
 * Plan defaults. Placeholders until the owner prices the plans (decision 6); enforcement is T-5. `hostedRunner` is
 * false everywhere until hosted mode is approved (decision 9).
 */
export const PLAN_ENTITLEMENTS: Readonly<Record<AccountPlan, AccountEntitlements>> = {
  free: { maxProjects: 3, maxMembers: 5, hostedRunner: false, maxConcurrency: 1, spendCapUsdMonth: 0 },
  team: { maxProjects: 50, maxMembers: 25, hostedRunner: false, maxConcurrency: 3, spendCapUsdMonth: 0 },
};

/** The JSON keys of `accounts.entitlements` (snake_case, as the ADR names them) and their bounds. */
const OVERRIDE_RULES: Readonly<Record<string, (value: unknown) => boolean>> = {
  max_projects: (value) => isIntegerIn(value, 0, 1000),
  max_members: (value) => isIntegerIn(value, 1, 1000),
  hosted_runner: (value) => typeof value === 'boolean',
  max_concurrency: (value) => isIntegerIn(value, 0, 32),
  spend_cap_usd_month: (value) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100_000,
};

function isIntegerIn(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An operator's override of the plan defaults: an object of known keys only, each within its bounds. */
export function isEntitlementsOverride(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    isRecord(value) &&
    Object.entries(value).every(
      ([key, field]) => Object.hasOwn(OVERRIDE_RULES, key) && OVERRIDE_RULES[key]?.(field) === true,
    )
  );
}

/**
 * The one reader of an account's limits: the plan's defaults with the operator's override on top. Fails closed: an
 * unknown plan or an override that does not pass the guard yields the free tier, never something wider.
 */
export function entitlementsOf(account: {
  readonly plan: string;
  readonly entitlements: unknown;
}): AccountEntitlements {
  const override = account.entitlements;
  if (!isAccountPlan(account.plan) || !isEntitlementsOverride(override)) {
    return PLAN_ENTITLEMENTS.free;
  }
  const base = PLAN_ENTITLEMENTS[account.plan];
  const hosted = override['hosted_runner'];
  return {
    maxProjects: numberOr(override['max_projects'], base.maxProjects),
    maxMembers: numberOr(override['max_members'], base.maxMembers),
    hostedRunner: typeof hosted === 'boolean' ? hosted : base.hostedRunner,
    maxConcurrency: numberOr(override['max_concurrency'], base.maxConcurrency),
    spendCapUsdMonth: numberOr(override['spend_cap_usd_month'], base.spendCapUsdMonth),
  };
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' ? value : fallback;
}

/** An account as its members see it (`GET /api/v1/accounts/:id/settings`, T-2). */
export interface AccountDto {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly plan: AccountPlan;
  readonly entitlements: AccountEntitlements;
  /** ISO 8601 UTC. */
  readonly createdAt: string;
  /** ISO 8601 UTC; a suspended account reads only and claims no jobs. */
  readonly suspendedAt: string | null;
}

export interface AccountMemberDto {
  readonly userId: string;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly role: MemberRole;
  /** ISO 8601 UTC. */
  readonly joinedAt: string;
}

/**
 * `GET /api/v1/accounts` (#464): the accounts the caller is a member of and its role in each, so the console can
 * address `/accounts/:id/*` without knowing an id up front. Never another account; no entitlements or plan here.
 */
export interface AccountMembershipDto {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly role: MemberRole;
  /** Since when all work of the account is stopped (#1559); `null` when it is not, absent from an older API. */
  readonly stoppedAt?: string | null;
}

export interface AccountMembershipListDto {
  readonly accounts: readonly AccountMembershipDto[];
  /** Whether this console offers its owners "Stop everything" (#1559, `ACCOUNT_STOP_OFFERED`); absent is no. */
  readonly isStopOffered?: boolean;
}

export interface AuditEventDto {
  readonly id: number;
  /** ISO 8601 UTC. */
  readonly at: string;
  readonly actorKind: AuditActorKind;
  readonly actor: string;
  readonly kind: AuditEventKind;
  readonly target: string | null;
  readonly details: Readonly<Record<string, unknown>>;
}

/** Newest first; `nextCursor` is the id to pass as `before` for the next page, `null` at the end. */
export interface AuditEventListDto {
  readonly events: readonly AuditEventDto[];
  readonly nextCursor: number | null;
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isEntitlements(value: unknown): value is AccountEntitlements {
  return (
    isRecord(value) &&
    isIntegerIn(value['maxProjects'], 0, 1000) &&
    isIntegerIn(value['maxMembers'], 1, 1000) &&
    typeof value['hostedRunner'] === 'boolean' &&
    isIntegerIn(value['maxConcurrency'], 0, 32) &&
    typeof value['spendCapUsdMonth'] === 'number' &&
    Number.isFinite(value['spendCapUsdMonth']) &&
    value['spendCapUsdMonth'] >= 0
  );
}

/** Narrows an answer of the Worker; the client renders no account it did not check. */
export function isAccountDto(value: unknown): value is AccountDto {
  return (
    isRecord(value) &&
    isUlid(value['id']) &&
    typeof value['slug'] === 'string' &&
    typeof value['name'] === 'string' &&
    isAccountPlan(value['plan']) &&
    isEntitlements(value['entitlements']) &&
    isTime(value['createdAt']) &&
    (value['suspendedAt'] === null || isTime(value['suspendedAt']))
  );
}

export function isAccountMemberDto(value: unknown): value is AccountMemberDto {
  return (
    isRecord(value) &&
    isUlid(value['userId']) &&
    typeof value['login'] === 'string' &&
    (value['avatarUrl'] === null || typeof value['avatarUrl'] === 'string') &&
    isMemberRole(value['role']) &&
    isTime(value['joinedAt'])
  );
}

export function isAuditEventDto(value: unknown): value is AuditEventDto {
  return (
    isRecord(value) &&
    typeof value['id'] === 'number' &&
    Number.isInteger(value['id']) &&
    isTime(value['at']) &&
    isAuditActorKind(value['actorKind']) &&
    typeof value['actor'] === 'string' &&
    isAuditEventKind(value['kind']) &&
    (value['target'] === null || typeof value['target'] === 'string') &&
    isRecord(value['details'])
  );
}

export function isAuditEventListDto(value: unknown): value is AuditEventListDto {
  return (
    isRecord(value) &&
    Array.isArray(value['events']) &&
    value['events'].every(isAuditEventDto) &&
    (value['nextCursor'] === null ||
      (typeof value['nextCursor'] === 'number' && Number.isInteger(value['nextCursor'])))
  );
}

export function isAccountMembershipDto(value: unknown): value is AccountMembershipDto {
  return (
    isRecord(value) &&
    isUlid(value['id']) &&
    typeof value['slug'] === 'string' &&
    typeof value['name'] === 'string' &&
    isMemberRole(value['role']) &&
    (value['stoppedAt'] === undefined || value['stoppedAt'] === null || isTime(value['stoppedAt']))
  );
}

export function isAccountMembershipListDto(value: unknown): value is AccountMembershipListDto {
  return (
    isRecord(value) &&
    Array.isArray(value['accounts']) &&
    value['accounts'].every(isAccountMembershipDto) &&
    (value['isStopOffered'] === undefined || typeof value['isStopOffered'] === 'boolean')
  );
}
