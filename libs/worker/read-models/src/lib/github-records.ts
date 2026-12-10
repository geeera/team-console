/**
 * The few fields of GitHub's issue, milestone and pull request JSON the read models use. Guards narrow GitHub's
 * answer; the records are our own shapes, cached and turned into DTOs — no GitHub type leaves the Worker.
 */

import type { IssueAuthor } from './untrusted-text';

export interface IssueRecord extends IssueAuthor {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly htmlUrl: string;
  readonly state: 'open' | 'closed';
  readonly labels: readonly string[];
  /** The issues API lists pull requests too; the plugin drops them (`"pull_request" not in i`). */
  readonly isPullRequest: boolean;
  /** ISO timestamp as GitHub sends it; `null` when the answer has none. */
  readonly updatedAt: string | null;
  /**
   * #1324, present only when GitHub sent it (a list row cached before #1324 has none): the milestone's number,
   * `sub_issues_summary` (the linked sub-issues and those closed) and `issue_dependencies_summary.blocked_by` (the
   * open issues blocking it). Structured links only; a body is never read for them.
   */
  readonly milestone?: number | null;
  readonly subIssues?: { readonly total: number; readonly completed: number };
  readonly openBlockers?: number;
}

export interface MilestoneRecord {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  /** ISO timestamp as GitHub sends it, `null` without a due date. */
  readonly dueOn: string | null;
  readonly htmlUrl: string;
  /** `open_issues` (issues and pull requests), when GitHub sent it (#1324: a closed sprint with open items). */
  readonly openIssues?: number;
}

export interface PullRequestRecord extends IssueAuthor {
  readonly number: number;
  readonly title: string;
  readonly htmlUrl: string;
  readonly draft: boolean;
  /** `head.sha`, the commit whose check runs give the CI state (#131); `null` when GitHub sent none usable. */
  readonly headSha: string | null;
  /** The description, for the issue it links (#277); empty when GitHub sent none. */
  readonly body: string;
  /** `head.ref`, the branch name (#277); `null` when GitHub sent none. */
  readonly headRef: string | null;
  /** `head.repo.full_name`, where the branch lives (#277: a fork is never a design source); `null` when unknown. */
  readonly headRepo: string | null;
}

type JsonRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIssueNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isLabel(value: unknown): boolean {
  // REST sends label objects; a plain name is accepted as well, as the plugin's `slim` does not care either.
  return typeof value === 'string' || (isRecord(value) && typeof value['name'] === 'string');
}

function isAuthor(value: unknown): boolean {
  // `user` is null for a deleted account ("ghost"); such an author is never trusted by login.
  return (
    value === null ||
    value === undefined ||
    (isRecord(value) &&
      typeof value['login'] === 'string' &&
      (value['type'] === undefined || typeof value['type'] === 'string'))
  );
}

function authorOf(raw: JsonRecord): IssueAuthor {
  const user = raw['user'];
  const login = isRecord(user) && typeof user['login'] === 'string' ? user['login'] : null;
  const type = isRecord(user) && typeof user['type'] === 'string' ? user['type'] : null;
  return { authorAssociation: String(raw['author_association']), authorLogin: login, authorType: type };
}

function labelName(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  return isRecord(value) && typeof value['name'] === 'string' ? value['name'] : '';
}

export function isGitHubIssue(value: unknown): value is JsonRecord {
  return (
    isRecord(value) &&
    isIssueNumber(value['number']) &&
    typeof value['title'] === 'string' &&
    (value['body'] === null || value['body'] === undefined || typeof value['body'] === 'string') &&
    typeof value['html_url'] === 'string' &&
    (value['state'] === 'open' || value['state'] === 'closed') &&
    Array.isArray(value['labels']) &&
    value['labels'].every(isLabel) &&
    typeof value['author_association'] === 'string' &&
    isAuthor(value['user'])
  );
}

/** Call only on a value `isGitHubIssue` accepted. */
export function issueRecordOf(raw: JsonRecord): IssueRecord {
  const labels = Array.isArray(raw['labels']) ? raw['labels'].map(labelName) : [];
  return {
    number: Number(raw['number']),
    title: String(raw['title']),
    body: typeof raw['body'] === 'string' ? raw['body'] : '',
    htmlUrl: String(raw['html_url']),
    state: raw['state'] === 'closed' ? 'closed' : 'open',
    labels,
    ...authorOf(raw),
    isPullRequest: raw['pull_request'] !== undefined && raw['pull_request'] !== null,
    updatedAt: typeof raw['updated_at'] === 'string' ? raw['updated_at'] : null,
    ...linksOf(raw),
  };
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The structured links a list row carries (#1324); a field GitHub did not send, or sent malformed, is left out. */
function linksOf(raw: JsonRecord): Pick<IssueRecord, 'milestone' | 'subIssues' | 'openBlockers'> {
  const milestone = raw['milestone'];
  const sub = raw['sub_issues_summary'];
  const dependencies = raw['issue_dependencies_summary'];
  return {
    ...(milestone === null
      ? { milestone: null }
      : isRecord(milestone) && isIssueNumber(milestone['number'])
        ? { milestone: milestone['number'] }
        : {}),
    ...(isRecord(sub) &&
    isCount(sub['total']) &&
    isCount(sub['completed']) &&
    sub['completed'] <= sub['total']
      ? { subIssues: { total: sub['total'], completed: sub['completed'] } }
      : {}),
    ...(isRecord(dependencies) && isCount(dependencies['blocked_by'])
      ? { openBlockers: dependencies['blocked_by'] }
      : {}),
  };
}

export function isGitHubMilestone(value: unknown): value is JsonRecord {
  return (
    isRecord(value) &&
    isIssueNumber(value['number']) &&
    typeof value['title'] === 'string' &&
    typeof value['state'] === 'string' &&
    (value['due_on'] === null || typeof value['due_on'] === 'string') &&
    typeof value['html_url'] === 'string'
  );
}

/** Call only on a value `isGitHubMilestone` accepted. */
export function milestoneRecordOf(raw: JsonRecord): MilestoneRecord {
  return {
    number: Number(raw['number']),
    title: String(raw['title']),
    state: String(raw['state']),
    dueOn: typeof raw['due_on'] === 'string' ? raw['due_on'] : null,
    htmlUrl: String(raw['html_url']),
    ...(isCount(raw['open_issues']) ? { openIssues: raw['open_issues'] } : {}),
  };
}

export function isGitHubPullRequest(value: unknown): value is JsonRecord {
  return (
    isRecord(value) &&
    isIssueNumber(value['number']) &&
    typeof value['title'] === 'string' &&
    typeof value['html_url'] === 'string' &&
    (value['draft'] === undefined || typeof value['draft'] === 'boolean') &&
    typeof value['author_association'] === 'string' &&
    isAuthor(value['user'])
  );
}

/** Call only on a value `isGitHubPullRequest` accepted. */
export function pullRequestRecordOf(raw: JsonRecord): PullRequestRecord {
  return {
    number: Number(raw['number']),
    title: String(raw['title']),
    htmlUrl: String(raw['html_url']),
    draft: raw['draft'] === true,
    headSha: headShaOf(raw['head']),
    body: typeof raw['body'] === 'string' ? raw['body'] : '',
    headRef: headRefOf(raw['head']),
    headRepo: headRepoOf(raw['head']),
    ...authorOf(raw),
  };
}

function headRefOf(head: unknown): string | null {
  const ref = isRecord(head) ? head['ref'] : undefined;
  return typeof ref === 'string' && ref !== '' ? ref : null;
}

function headRepoOf(head: unknown): string | null {
  // `head.repo` is null when the fork was deleted; such a pull request has no repository to trust.
  const repo = isRecord(head) ? head['repo'] : undefined;
  const fullName = isRecord(repo) ? repo['full_name'] : undefined;
  return typeof fullName === 'string' && fullName !== '' ? fullName : null;
}

// SHA-1 (40) or SHA-256 (64) object names.
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function headShaOf(head: unknown): string | null {
  // The sha goes into a GitHub path: only a full lowercase hex sha is kept.
  const sha = isRecord(head) ? head['sha'] : undefined;
  return typeof sha === 'string' && COMMIT_SHA.test(sha) ? sha : null;
}
