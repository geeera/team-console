import type { SprintCiState } from '@shared/contracts';

/**
 * Provider-neutral repository-side types (ADR 0006 "VCS adapter"): "pull request" covers a GitLab merge request.
 * Nothing here is a provider's raw shape; every adapter narrows its provider's JSON into these.
 */

export type VcsProvider = 'github' | 'gitlab';

/**
 * A repository as the registry knows it. `owner`/`name` build the provider's paths (never a client-chosen string);
 * `externalId` is the provider's repository id when the registry recorded one (`projects.repo_id`), so a renamed
 * or transferred repository is never read in its place.
 */
export interface RepoRef {
  readonly provider: VcsProvider;
  readonly owner: string;
  readonly name: string;
  readonly externalId: string | null;
}

export interface Repository {
  readonly externalId: string;
  /** `owner/name` as the provider spells it now. */
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly visibility: 'public' | 'private';
  readonly htmlUrl: string;
}

export interface Branch {
  readonly name: string;
  /** The head commit, 40 lower-case hex. */
  readonly sha: string;
  readonly protected: boolean;
}

/** One page of a list; `nextPage` is the page to ask for next, `null` at the end. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextPage: number | null;
}

export interface PageOpts {
  /** 1-based. */
  readonly page?: number;
  /** At most 100 (the providers' page cap). */
  readonly perPage?: number;
}

export interface FileContent {
  readonly path: string;
  /** The blob's object id. */
  readonly sha: string;
  readonly size: number;
  readonly bytes: Uint8Array;
  /** The bytes as UTF-8, `null` when they are not valid UTF-8. */
  readonly text: string | null;
}

export type PullRequestState = 'open' | 'closed' | 'merged';

export const PULL_REQUEST_STATES: readonly PullRequestState[] = ['open', 'closed', 'merged'];

export function isPullRequestState(value: unknown): value is PullRequestState {
  return typeof value === 'string' && (PULL_REQUEST_STATES as readonly string[]).includes(value);
}

export interface PullRequest {
  /** The provider's id of the pull request (stable across renames of its branch). */
  readonly externalId: string;
  readonly number: number;
  /** As the provider sends it: untrusted text, cleaned only where it is shown. */
  readonly title: string;
  readonly state: PullRequestState;
  readonly draft: boolean;
  readonly headRef: string;
  readonly headSha: string;
  readonly baseRef: string;
  /** `owner/name` of the head's repository, `null` when the provider names none (a deleted fork). */
  readonly headRepository: string | null;
  readonly authorLogin: string | null;
  /** The pull request's page, built by the adapter from the repository and number, never taken from a payload. */
  readonly url: string;
  /** The provider's last change, ISO 8601 UTC (`2026-11-09T10:00:00Z`): orders deliveries that race. */
  readonly updatedAt: string;
  /** When the pull request was opened, ISO 8601 UTC; `null` when the provider sent no usable time. */
  readonly openedAt: string | null;
  /** When it was merged, ISO 8601 UTC; `null` while it is not merged. */
  readonly mergedAt: string | null;
}

/**
 * A pull request as the merge judgement reads it live (#1556): what `PullRequest` holds, plus the parts the D1 mirror
 * never stores. `body` and `labels` are untrusted text, used only to demand more checks, never to skip one.
 */
export interface PullRequestDetail extends PullRequest {
  readonly body: string;
  readonly labels: readonly string[];
  /** The provider's mergeability: `false` is a conflict, `null` while it is not computed yet. */
  readonly mergeable: boolean | null;
  /** The provider's id of the head's repository; `null` when it names none (a deleted fork). */
  readonly headRepositoryId: string | null;
}

/** A submitted (or pending) review of a pull request, as the provider lists it. */
export interface PullRequestReview {
  readonly id: number;
  /** `null` for a deleted account. */
  readonly login: string | null;
  /** The provider's account type (`Bot`, `User`); `null` when it names none. */
  readonly userType: string | null;
  /** `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED` or `PENDING`. */
  readonly state: string;
  readonly body: string;
  readonly commitId: string | null;
  /** As the provider sent it; `null` for a pending review. */
  readonly submittedAt: string | null;
}

/**
 * Whether one pull request review is still as it was submitted (#1556), from the provider's edit history. The merge
 * judgement counts a verdict only as it was posted, so this carries the marks, never the text.
 */
export interface PullRequestReviewEdit {
  /** The review's id as `PullRequestReview.id` spells it; `null` when the provider names none. */
  readonly id: number | null;
  /** The author as `PullRequestReview.login` spells it (`slug[bot]` for an app); `null` for a deleted account. */
  readonly login: string | null;
  readonly state: string | null;
  readonly submittedAt: string | null;
  /** Edited by anyone since it was submitted, or a record that cannot say. */
  readonly edited: boolean;
}

/** A comment on an issue or a pull request's conversation. */
export interface IssueComment {
  readonly id: number;
  readonly login: string | null;
  readonly userType: string | null;
  readonly body: string;
  /** Exactly as the provider sent them: an edit is told by comparing the two strings. */
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

/** One event of an issue or a pull request (a label added or removed, a comment deleted, …). */
export interface IssueEvent {
  readonly event: string;
  /** The label's name at the time, for `labeled` and `unlabeled`. */
  readonly labelName: string | null;
}

/** An issue as the merge judgement reads a linked one; a pull request answers on the same path. */
export interface IssueSummary {
  readonly number: number;
  readonly isPullRequest: boolean;
  readonly labels: readonly string[];
}

export interface CiCheckRun {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

export interface CiCommitStatus {
  readonly context: string;
  readonly state: string;
}

export interface CiCheckSuite {
  readonly id: number;
  /** The app that runs the suite (`github-actions`); `null` when the provider names none. */
  readonly appSlug: string | null;
  readonly status: string;
}

/** A list read up to a page limit; `complete` is false when the provider had more. */
export interface BoundedList<T> {
  readonly items: readonly T[];
  readonly complete: boolean;
}

/** Everything that decides a commit's CI for the merge judgement (#1556): check runs, legacy statuses, check suites. */
export interface CiChecks {
  readonly runs: BoundedList<CiCheckRun>;
  readonly statuses: BoundedList<CiCommitStatus>;
  readonly suites: BoundedList<CiCheckSuite>;
}

export type ChangedFileStatus =
  'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';

export interface ChangedFile {
  readonly path: string;
  /** The path before a rename or copy, else `null`. */
  readonly previousPath: string | null;
  readonly status: ChangedFileStatus;
  readonly additions: number;
  readonly deletions: number;
}

/** A head commit's CI, summarised as the board shows it (#131): the shared `SprintCiState` set. */
export type CiState = SprintCiState;

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export interface MergeResult {
  readonly sha: string;
}

export interface ScopedToken {
  readonly token: string;
  readonly expiresAt: string;
}

export interface VcsCapabilities {
  readonly mergeMethods: readonly MergeMethod[];
  readonly draft: boolean;
  readonly checkRuns: boolean;
  /** The largest file `files.read` can return inline, in bytes. */
  readonly fileSizeLimit: number;
}

export interface VcsRepositoryOfEvent {
  readonly externalId: string;
  readonly fullName: string;
}

export type PullRequestEventKind =
  | 'pr.opened'
  | 'pr.reopened'
  | 'pr.synchronize'
  | 'pr.edited'
  | 'pr.ready'
  | 'pr.draft'
  | 'pr.closed'
  | 'pr.merged';

/**
 * A delivery normalised (ADR 0006 "VCS adapter"). Only what the `hooks` Worker acts on: pull request changes, a
 * finished CI run and a push. Installation events stay the hooks Worker's own (ADR 0003 decision 5).
 */
export type VcsEvent =
  | {
      readonly kind: PullRequestEventKind;
      readonly repository: VcsRepositoryOfEvent;
      readonly installationId: number | null;
      readonly pullRequest: PullRequest;
    }
  | {
      readonly kind: 'ci.completed';
      readonly repository: VcsRepositoryOfEvent;
      readonly installationId: number | null;
      readonly sha: string;
    }
  | {
      readonly kind: 'push';
      readonly repository: VcsRepositoryOfEvent;
      readonly installationId: number | null;
      /** The full ref, e.g. `refs/heads/main`. */
      readonly ref: string;
    };

/** A delivery as the hooks Worker read it: the event name header and the JSON body, already signature-checked. */
export interface VcsDelivery {
  readonly event: string;
  readonly payload: unknown;
}
