import { httpFailureOf, kindBySlug, type HttpFailureTable } from '@console/shared/api';
import {
  ACTIONS_SETUP_PR_PROVENANCES,
  isGitHubUiUrl,
  type ActionsSetupPrDto,
  type ActionsSetupPrProvenance,
} from '@shared/contracts';

/** A retry time when a 429 names none. */
const DEFAULT_RETRY_SECONDS = 60;

/**
 * Why `GET …/actions-setup` (or the file read) gave no answer, from the status and problem slug only (never `detail`):
 * - `forbidden` — 403 `owner-only`: a member; nothing is shown and GitHub was never asked;
 * - `not-found` — 404: archived, unknown or another account's project, one answer for all three;
 * - `github` — 502 `github-unavailable`: GitHub did not answer, no partial items;
 * - `misconfigured` — 503 `console-origin-misconfigured`: the console's own configuration, not the customer's repo;
 * - `unverified` — 422 `dispatch-repository-unverified`;
 * - `rate` — 429, with the time a re-check is allowed again;
 * - `offline` — no answer; `failed` — anything else (5xx, a timeout, an answer outside its contract, an expired
 *   Access session: the app root replaces the screen with «Сессия истекла», #1254).
 */
export type ActionsCheckProblem =
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'github' }
  | { readonly kind: 'misconfigured' }
  | { readonly kind: 'unverified' }
  | { readonly kind: 'rate'; readonly retryAt: string }
  | { readonly kind: 'offline' }
  | { readonly kind: 'failed' };

const ACTIONS_CHECK_FAILURES: HttpFailureTable<ActionsCheckProblem['kind']> = {
  unexpected: 'failed',
  sessionExpired: 'failed',
  offline: 'offline',
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    422: kindBySlug({ 'dispatch-repository-unverified': 'unverified' }, 'failed'),
    429: 'rate',
    502: kindBySlug({ 'github-unavailable': 'github' }, 'failed'),
    503: kindBySlug({ 'console-origin-misconfigured': 'misconfigured' }, 'failed'),
  },
  otherwise: 'failed',
};

export function actionsCheckProblemOf(error: unknown, now: number = Date.now()): ActionsCheckProblem {
  const { kind, problem } = httpFailureOf(error, ACTIONS_CHECK_FAILURES);
  return kind === 'rate' ? { kind, retryAt: retryAtOf(problem?.retryAfterSeconds ?? null, now) } : { kind };
}

/**
 * Every answer of `POST …/actions-setup/workflow-pr` that opened no pull request (#759 PR 5 scope, the route's
 * `ACTIONS_WORKFLOW_PR_REFUSALS` plus the shared ones). Links and PR urls are kept only when they point at
 * `https://github.com/`; anything else is dropped, never rendered.
 */
export type WorkflowPrRefusal =
  /** 409: a PR from the console's branch is open; `pr` is null when the answer did not name it. */
  | { readonly kind: 'pr-open'; readonly pr: ActionsSetupPrDto | null }
  /** 409: the console's branch is left from an earlier attempt (#844); the customer deletes it on GitHub. */
  | { readonly kind: 'branch-exists'; readonly link: string | null }
  | { readonly kind: 'tampered' }
  | {
      readonly kind: 'permission-missing';
      readonly permissions: readonly string[];
      readonly link: string | null;
    }
  | { readonly kind: 'ready' }
  | { readonly kind: 'downgrade'; readonly pins: readonly string[] }
  /** 503 `github-write-disabled`: the operator's kill switch; the Copy path stays. */
  | { readonly kind: 'write-disabled' }
  | { readonly kind: 'misconfigured' }
  | { readonly kind: 'unverified' }
  | { readonly kind: 'rate'; readonly retryAt: string }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'failed' };

type WorkflowPrRefusalKind = WorkflowPrRefusal['kind'];

// A slug means the same under any status; an expired Access session is `failed` (the app root takes over, #1254).
const WORKFLOW_PR_REFUSALS: HttpFailureTable<WorkflowPrRefusalKind> = {
  unexpected: 'failed',
  sessionExpired: 'failed',
  offline: 'offline',
  bySlug: {
    'actions-setup-pr-open': 'pr-open',
    'actions-setup-branch-exists': 'branch-exists',
    'actions-setup-pr-tampered': 'tampered',
    'actions-permission-missing': 'permission-missing',
    'actions-setup-ready': 'ready',
    'actions-setup-downgrade': 'downgrade',
    'github-write-disabled': 'write-disabled',
    'console-origin-misconfigured': 'misconfigured',
    'dispatch-repository-unverified': 'unverified',
  },
  byStatus: { 403: 'forbidden', 404: 'not-found', 429: 'rate' },
  otherwise: 'failed',
};

export function workflowPrRefusalOf(error: unknown, now: number = Date.now()): WorkflowPrRefusal {
  const { kind, problem } = httpFailureOf(error, WORKFLOW_PR_REFUSALS);
  const extensions = problem?.extensions ?? {};
  const link = isGitHubUiUrl(extensions['link']) ? extensions['link'] : null;
  switch (kind) {
    case 'pr-open':
      return { kind, pr: prOf(extensions) };
    case 'branch-exists':
      return { kind, link };
    case 'permission-missing':
      return { kind, permissions: wordsOf(extensions['permissions']), link };
    case 'downgrade':
      return { kind, pins: wordsOf(extensions['pins']) };
    case 'rate':
      return { kind, retryAt: retryAtOf(problem?.retryAfterSeconds ?? null, now) };
    default:
      return { kind };
  }
}

function retryAtOf(seconds: number | null, now: number): string {
  return new Date(now + (seconds ?? DEFAULT_RETRY_SECONDS) * 1000).toISOString();
}

/** Permission and pin names are short identifiers; anything else is left out rather than shown. */
function wordsOf(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((word): word is string => typeof word === 'string' && /^[a-z0-9_.@ -]{1,40}$/i.test(word))
    : [];
}

function prOf(extensions: Readonly<Record<string, unknown>>): ActionsSetupPrDto | null {
  const { number, url, provenance } = extensions;
  if (
    typeof number !== 'number' ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    !isGitHubUiUrl(url) ||
    !(ACTIONS_SETUP_PR_PROVENANCES as readonly unknown[]).includes(provenance)
  ) {
    return null;
  }
  return { number, url, provenance: provenance as ActionsSetupPrProvenance };
}
