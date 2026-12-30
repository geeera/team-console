import { instantOf, isRepoFullName } from '@shared/contracts';
import { repoUrlOf } from '@worker/read-models';
import type {
  Branch,
  ChangedFile,
  ChangedFileStatus,
  CiCheckRun,
  CiCheckSuite,
  CiCommitStatus,
  IssueComment,
  IssueEvent,
  IssueSummary,
  PullRequest,
  PullRequestDetail,
  PullRequestReview,
  PullRequestReviewEdit,
  Repository,
} from '@worker/vcs';

/**
 * GitHub's JSON narrowed into the neutral VCS types, from REST answers and webhook payloads alike (a delivery's
 * `pull_request` is the REST shape). Every function returns `null` for a value of another shape, never a partial
 * record: GitHub's text is untrusted, and only what passed here reaches D1.
 */

type JsonRecord = Readonly<Record<string, unknown>>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectAt(source: JsonRecord, key: string): JsonRecord | null {
  const value = source[key];
  return isRecord(value) ? value : null;
}

function stringAt(source: JsonRecord, key: string): string | null {
  const value = source[key];
  return typeof value === 'string' ? value : null;
}

function positiveIntAt(source: JsonRecord, key: string): number | null {
  const value = source[key];
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function countAt(source: JsonRecord, key: string): number | null {
  const value = source[key];
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const SHA = /^[0-9a-f]{40}$/;

export function isCommitSha(value: unknown): value is string {
  return typeof value === 'string' && SHA.test(value);
}

// git check-ref-format's rules that matter for a path or a column: no control characters, space, `~^:?*[\`, no `..`,
// no `@{`, not ending in `.lock` or `/`. GitHub caps branch names at 255 bytes.
const REF_FORBIDDEN = /[~^:?*[\\]/;

/** A C0 control character, a space or DEL anywhere in `value`. */
function hasControlOrSpace(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function isBranchName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 255 &&
    !REF_FORBIDDEN.test(value) &&
    !hasControlOrSpace(value) &&
    !value.includes('..') &&
    !value.includes('@{') &&
    !value.includes('//') &&
    !value.startsWith('/') &&
    !value.startsWith('-') &&
    !value.endsWith('/') &&
    !value.endsWith('.') &&
    !value.endsWith('.lock') &&
    value !== '@'
  );
}

/** GitHub's 256-character title limit, with room for the multi-unit characters `length` counts twice. */
export const TITLE_MAX_LENGTH = 1024;
const LOGIN_MAX_LENGTH = 39;
// A user's login or an app's `slug[bot]`; anything else (a payload's free text in `login`) is no author.
const LOGIN = /^[A-Za-z0-9-]+(\[bot\])?$/;

function isAuthorLogin(value: string | null): value is string {
  return value !== null && value.length <= LOGIN_MAX_LENGTH && LOGIN.test(value);
}

/** The pull request's page, built from the repository and number (a payload's `html_url` is never stored). */
export function pullRequestUrlOf(fullName: string, number: number): string {
  const [owner = '', name = ''] = fullName.split('/');
  return `${repoUrlOf({ owner, name })}/pull/${String(number)}`;
}

/**
 * A pull request of `repoFullName` (REST `GET …/pulls/{n}`, a list item or a webhook's `pull_request`). `merged_at`
 * set means merged, whatever `state` says; `draft` absent (old payloads) means not a draft. `created_at` and
 * `merged_at` are kept as `openedAt`/`mergedAt` (#783 S1): absent or `null` is `null`, malformed refuses the record.
 */
export function pullRequestOf(raw: unknown, repoFullName: string): PullRequest | null {
  if (!isRecord(raw) || !isRepoFullName(repoFullName)) {
    return null;
  }
  const id = positiveIntAt(raw, 'id');
  const number = positiveIntAt(raw, 'number');
  const title = stringAt(raw, 'title');
  const state = stringAt(raw, 'state');
  const head = objectAt(raw, 'head');
  const base = objectAt(raw, 'base');
  const updatedAt = instantOf(raw['updated_at']);
  const draft = raw['draft'];
  const mergedAt = raw['merged_at'];
  const createdAt = raw['created_at'];
  if (
    id === null ||
    number === null ||
    title === null ||
    title.length > TITLE_MAX_LENGTH ||
    (state !== 'open' && state !== 'closed') ||
    head === null ||
    base === null ||
    updatedAt === null ||
    (draft !== undefined && typeof draft !== 'boolean') ||
    (mergedAt !== undefined && mergedAt !== null && instantOf(mergedAt) === null) ||
    (createdAt !== undefined && createdAt !== null && instantOf(createdAt) === null)
  ) {
    return null;
  }
  const headRef = stringAt(head, 'ref');
  const headSha = stringAt(head, 'sha');
  const baseRef = stringAt(base, 'ref');
  if (!isBranchName(headRef) || !isCommitSha(headSha) || !isBranchName(baseRef)) {
    return null;
  }
  const headRepoValue = objectAt(head, 'repo');
  const headRepository = headRepoValue === null ? null : stringAt(headRepoValue, 'full_name');
  const user = objectAt(raw, 'user');
  const login = user === null ? null : stringAt(user, 'login');
  const mergedAtInstant = instantOf(mergedAt);
  return {
    externalId: String(id),
    number,
    title,
    state: mergedAtInstant === null ? state : 'merged',
    draft: draft === true,
    headRef,
    headSha,
    baseRef,
    headRepository: isRepoFullName(headRepository) ? headRepository : null,
    authorLogin: isAuthorLogin(login) ? login : null,
    url: pullRequestUrlOf(repoFullName, number),
    updatedAt,
    openedAt: instantOf(createdAt),
    mergedAt: mergedAtInstant,
  };
}

/** `GET /repos/{owner}/{repo}`. */
export function repositoryOf(raw: unknown): Repository | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = positiveIntAt(raw, 'id');
  const fullName = stringAt(raw, 'full_name');
  const defaultBranch = stringAt(raw, 'default_branch');
  const isPrivate = raw['private'];
  if (
    id === null ||
    !isRepoFullName(fullName) ||
    !isBranchName(defaultBranch) ||
    typeof isPrivate !== 'boolean'
  ) {
    return null;
  }
  const [owner = '', name = ''] = fullName.split('/');
  return {
    externalId: String(id),
    fullName,
    defaultBranch,
    visibility: isPrivate ? 'private' : 'public',
    htmlUrl: repoUrlOf({ owner, name }),
  };
}

/** `GET …/branches/{name}` and a `GET …/branches` item (`protected` absent on old answers means unprotected). */
export function branchOf(raw: unknown): Branch | null {
  if (!isRecord(raw)) {
    return null;
  }
  const name = stringAt(raw, 'name');
  const commit = objectAt(raw, 'commit');
  const sha = commit === null ? null : stringAt(commit, 'sha');
  const isProtected = raw['protected'];
  if (
    !isBranchName(name) ||
    !isCommitSha(sha) ||
    (isProtected !== undefined && typeof isProtected !== 'boolean')
  ) {
    return null;
  }
  return { name, sha, protected: isProtected === true };
}

const FILE_STATUSES: ReadonlySet<string> = new Set<ChangedFileStatus>([
  'added',
  'removed',
  'modified',
  'renamed',
  'copied',
  'changed',
  'unchanged',
]);

function isFileStatus(value: string | null): value is ChangedFileStatus {
  return value !== null && FILE_STATUSES.has(value);
}

const PATH_MAX_LENGTH = 4096;

function isRepoPath(value: string | null): value is string {
  return value !== null && value.length >= 1 && value.length <= PATH_MAX_LENGTH && !value.includes('\u0000');
}

/** The merge base's sha in GitHub's compare answer. */
export function mergeBaseOf(raw: unknown): string | null {
  const commit = isRecord(raw) ? objectAt(raw, 'merge_base_commit') : null;
  const sha = commit === null ? null : commit['sha'];
  return isCommitSha(sha) ? sha : null;
}

/** `GET …/pulls/{n}/files` item. */
export function changedFileOf(raw: unknown): ChangedFile | null {
  if (!isRecord(raw)) {
    return null;
  }
  const path = stringAt(raw, 'filename');
  const status = stringAt(raw, 'status');
  const additions = countAt(raw, 'additions');
  const deletions = countAt(raw, 'deletions');
  const previous = raw['previous_filename'];
  if (
    !isRepoPath(path) ||
    !isFileStatus(status) ||
    additions === null ||
    deletions === null ||
    (previous !== undefined && (typeof previous !== 'string' || !isRepoPath(previous)))
  ) {
    return null;
  }
  return { path, previousPath: typeof previous === 'string' ? previous : null, status, additions, deletions };
}

// #1556: the live reads of the merge judgement. Text stays untrusted and is only ever matched, never shown here.

/** A body far above GitHub's own 65,536-character cap is not GitHub's answer. */
const BODY_MAX_LENGTH = 262_144;
const SHORT_TEXT_MAX_LENGTH = 1024;

function nullableStringAt(
  source: JsonRecord,
  key: string,
  max = SHORT_TEXT_MAX_LENGTH,
): string | null | undefined {
  const value = source[key];
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === 'string' && value.length <= max ? value : undefined;
}

/** `user.login` and `user.type`; a deleted account (`user: null`) names neither. */
function userOf(raw: JsonRecord): { readonly login: string | null; readonly type: string | null } | null {
  const user = raw['user'];
  if (user === null || user === undefined) {
    return { login: null, type: null };
  }
  if (!isRecord(user)) {
    return null;
  }
  const login = nullableStringAt(user, 'login');
  const type = nullableStringAt(user, 'type');
  return login === undefined || type === undefined ? null : { login, type };
}

// GraphQL's `fullDatabaseId` is a BigInt sent as a decimal string; REST's review id is a number.
const DATABASE_ID = /^[1-9][0-9]{0,15}$/;

/** A review's REST id from GraphQL's `fullDatabaseId`: `null` when absent, `undefined` for another shape. */
function databaseIdOf(value: unknown): number | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || !DATABASE_ID.test(value)) {
    return undefined;
  }
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

/** GraphQL names a GitHub App's bot `slug`; REST calls it `slug[bot]`. `null` for a deleted account. */
function graphqlLoginOf(author: unknown): string | null | undefined {
  if (author === undefined || author === null) {
    return null;
  }
  if (!isRecord(author)) {
    return undefined;
  }
  const login = nullableStringAt(author, 'login');
  const typename = nullableStringAt(author, '__typename');
  if (login === undefined || typename === undefined) {
    return undefined;
  }
  if (login === null || login === '') {
    return null;
  }
  return typename === 'Bot' && !login.endsWith('[bot]') ? `${login}[bot]` : login;
}

/**
 * One node of GraphQL's `PullRequest.reviews` (#1556): its id, author, state, submission time and whether it was
 * edited. Any one of `lastEditedAt`, `includesCreatedEdit` or a non-zero `userContentEdits.totalCount` is an edit,
 * and a node that cannot say (no count, or no node at all) is taken as edited.
 */
export function reviewEditOf(raw: unknown): PullRequestReviewEdit | null {
  if (raw === null) {
    return { id: null, login: null, state: null, submittedAt: null, edited: true };
  }
  if (!isRecord(raw)) {
    return null;
  }
  const id = databaseIdOf(raw['fullDatabaseId']);
  const login = graphqlLoginOf(raw['author']);
  const state = nullableStringAt(raw, 'state');
  const submittedAt = nullableStringAt(raw, 'submittedAt');
  const lastEditedAt = nullableStringAt(raw, 'lastEditedAt');
  const createdEdit = raw['includesCreatedEdit'];
  const edits = raw['userContentEdits'];
  if (
    id === undefined ||
    login === undefined ||
    state === undefined ||
    submittedAt === undefined ||
    lastEditedAt === undefined ||
    (createdEdit !== undefined && createdEdit !== null && typeof createdEdit !== 'boolean') ||
    (edits !== undefined && edits !== null && !isRecord(edits))
  ) {
    return null;
  }
  const total = isRecord(edits) ? countAt(edits, 'totalCount') : null;
  const edited = (lastEditedAt !== null && lastEditedAt !== '') || createdEdit === true || total !== 0;
  return { id, login, state, submittedAt, edited };
}

/** Label names of an issue or a pull request; `null` for a list of another shape. */
function labelNamesOf(raw: JsonRecord): string[] | null {
  const labels = raw['labels'];
  if (labels === undefined || labels === null) {
    return [];
  }
  if (!Array.isArray(labels)) {
    return null;
  }
  const names: string[] = [];
  for (const label of labels) {
    const name = isRecord(label) ? label['name'] : label;
    if (typeof name !== 'string' || name.length > SHORT_TEXT_MAX_LENGTH) {
      return null;
    }
    names.push(name);
  }
  return names;
}

/** `GET …/pulls/{n}` with what the mirror leaves out: body, labels, mergeability, the head repository's id. */
export function pullRequestDetailOf(raw: unknown, repoFullName: string): PullRequestDetail | null {
  const pull = pullRequestOf(raw, repoFullName);
  if (pull === null || !isRecord(raw)) {
    return null;
  }
  const body = nullableStringAt(raw, 'body', BODY_MAX_LENGTH);
  const labels = labelNamesOf(raw);
  const mergeable = raw['mergeable'];
  const head = objectAt(raw, 'head');
  const headRepo = head === null ? null : objectAt(head, 'repo');
  const headRepoId = headRepo === null ? null : positiveIntAt(headRepo, 'id');
  if (
    body === undefined ||
    labels === null ||
    (mergeable !== undefined && mergeable !== null && typeof mergeable !== 'boolean')
  ) {
    return null;
  }
  return {
    ...pull,
    body: body ?? '',
    labels,
    mergeable: typeof mergeable === 'boolean' ? mergeable : null,
    headRepositoryId: headRepoId === null ? null : String(headRepoId),
  };
}

/** A `GET …/pulls/{n}/reviews` item. */
export function reviewOf(raw: unknown): PullRequestReview | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = positiveIntAt(raw, 'id');
  const user = userOf(raw);
  const state = stringAt(raw, 'state');
  const body = nullableStringAt(raw, 'body', BODY_MAX_LENGTH);
  const commitId = nullableStringAt(raw, 'commit_id');
  const submittedAt = nullableStringAt(raw, 'submitted_at');
  if (
    id === null ||
    user === null ||
    state === null ||
    state.length > SHORT_TEXT_MAX_LENGTH ||
    body === undefined ||
    commitId === undefined ||
    submittedAt === undefined
  ) {
    return null;
  }
  return {
    id,
    login: user.login,
    userType: user.type,
    state,
    body: body ?? '',
    commitId,
    submittedAt,
  };
}

/** A `GET …/issues/{n}/comments` item; the two times are kept exactly as sent. */
export function issueCommentOf(raw: unknown): IssueComment | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = positiveIntAt(raw, 'id');
  const user = userOf(raw);
  const body = nullableStringAt(raw, 'body', BODY_MAX_LENGTH);
  const createdAt = nullableStringAt(raw, 'created_at');
  const updatedAt = nullableStringAt(raw, 'updated_at');
  if (
    id === null ||
    user === null ||
    body === undefined ||
    createdAt === undefined ||
    updatedAt === undefined
  ) {
    return null;
  }
  return { id, login: user.login, userType: user.type, body: body ?? '', createdAt, updatedAt };
}

/** A `GET …/issues/{n}/events` item, reduced to its kind and, for a label event, the label's name then. */
export function issueEventOf(raw: unknown): IssueEvent | null {
  if (!isRecord(raw)) {
    return null;
  }
  const event = stringAt(raw, 'event');
  const label = raw['label'];
  const labelName = isRecord(label) ? nullableStringAt(label, 'name') : null;
  if (event === null || event.length > SHORT_TEXT_MAX_LENGTH || labelName === undefined) {
    return null;
  }
  return { event, labelName };
}

/** `GET …/issues/{n}`: a pull request answers too, with a `pull_request` member. */
export function issueSummaryOf(raw: unknown): IssueSummary | null {
  if (!isRecord(raw)) {
    return null;
  }
  const number = positiveIntAt(raw, 'number');
  const labels = labelNamesOf(raw);
  if (number === null || labels === null) {
    return null;
  }
  return { number, isPullRequest: 'pull_request' in raw, labels };
}

/** A check run of `GET …/commits/{sha}/check-runs`. */
export function checkRunOf(raw: unknown): CiCheckRun | null {
  if (!isRecord(raw)) {
    return null;
  }
  const name = stringAt(raw, 'name');
  const status = stringAt(raw, 'status');
  const conclusion = nullableStringAt(raw, 'conclusion');
  if (name === null || name.length > SHORT_TEXT_MAX_LENGTH || status === null || conclusion === undefined) {
    return null;
  }
  return { name, status, conclusion };
}

/** A commit status of `GET …/commits/{sha}/statuses`. */
export function commitStatusOf(raw: unknown): CiCommitStatus | null {
  if (!isRecord(raw)) {
    return null;
  }
  const context = stringAt(raw, 'context');
  const state = stringAt(raw, 'state');
  if (context === null || context.length > SHORT_TEXT_MAX_LENGTH || state === null) {
    return null;
  }
  return { context, state };
}

/** A check suite of `GET …/commits/{sha}/check-suites`. */
export function checkSuiteOf(raw: unknown): CiCheckSuite | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = positiveIntAt(raw, 'id');
  const status = stringAt(raw, 'status');
  const app = raw['app'];
  const appSlug = isRecord(app) ? nullableStringAt(app, 'slug') : null;
  if (id === null || status === null || appSlug === undefined) {
    return null;
  }
  return { id, appSlug, status };
}
