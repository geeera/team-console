import { partitionTeamComments, type RunLogComment } from '@worker/run-log';
import { clip } from './compose';
import { itemRefs } from './item-refs';
import { coded, type SecurityReason } from './reasons';

/**
 * The plugin's GitHub-era link reading (`github_linked_items` of `scripts/pr`, #64/#66/#69/#72) in its REST-only mode,
 * the only one a Worker has: a link is the team app's record on the PR, never the title, body or branch name, which
 * the PR's author writes. Every doubt makes SECURITY required with a reason; nothing here can drop a requirement.
 */

/** A read that answered, or why it did not (a failed or unfinished read). */
export type GitHubRead<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string };

/** An issue comment as `GET …/issues/{n}/comments` lists it. */
export interface IssueCommentFact {
  readonly id?: number | null;
  readonly body?: string | null;
  readonly created_at?: string | null;
  readonly updated_at?: string | null;
  readonly user?: { readonly login?: string | null; readonly type?: string | null } | null;
}

/** An issue event as `GET …/issues/{n}/events` lists it. */
export interface IssueEventFact {
  readonly event?: string | null;
  readonly label?: { readonly name?: string | null } | null;
}

/** An issue (or a pull request, which carries `pull_request`) as `GET …/issues/{n}` answers it. */
export interface IssueFact {
  readonly labels?: readonly { readonly name?: string | null }[] | null;
  readonly pull_request?: unknown;
}

export interface GitHubLinkReads {
  comments(number: number): Promise<GitHubRead<readonly IssueCommentFact[]>>;
  events(number: number): Promise<GitHubRead<readonly IssueEventFact[]>>;
  issue(number: number): Promise<GitHubRead<IssueFact>>;
}

export interface LinkPullRequest {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly headRef: string;
  readonly authorLogin: string | null;
}

/** The team app's bot whose records count, or why there is none (the caller's words). */
export type LinkRecorder =
  { readonly kind: 'known'; readonly login: string } | { readonly kind: 'none'; readonly why: string };

export interface LinkLimits {
  /** Linked issues read (two reads each); more is SECURITY required. */
  readonly linkedIssues: number;
  /** Issues the title or body names that are read to tell an issue from a PR; more is SECURITY required. */
  readonly namedIssues: number;
}

/**
 * Why a link record's edit history and the deleted comments' authors are not read here: the plugin reads both through
 * GraphQL, the console reads the link records through REST only, so the plugin's REST-only rules apply (an edited
 * record is untrusted, any deletion counts). The reviews' edit history is read through GraphQL (`review-history.ts`).
 */
export const NO_GRAPHQL = 'the console reads the link records through REST only';

export interface LinkedItems {
  /** The linked issues' labels (the PR's own come first, from the caller). */
  readonly labels: string[];
  readonly reasons: SecurityReason[];
}

const LINK_RECORD = /^<!-- product-team:pr-link #([1-9][0-9]{0,8}) -->(?:\r?\n|$)/;
const SECURITY_LABEL = 'security';

const sameLogin = (a: string | null | undefined, b: string): boolean =>
  typeof a === 'string' && a !== '' && a.toLowerCase() === b.toLowerCase();

/**
 * The plugin's `is_security_label`: any case, so a label renamed to `Security` still shows in the history. Python's
 * `casefold` also folds the long s (U+017F) to `s`, which `toLowerCase` keeps.
 */
function isSecurityLabel(name: string): boolean {
  return name.toLowerCase().replaceAll('\u017f', 's') === SECURITY_LABEL;
}

/** `recorded_items` in REST-only mode: the recorder's records REST proves unedited; any edited one is a reason. */
function recordedItems(
  comments: readonly IssueCommentFact[],
  recorder: string,
): { readonly items: number[]; readonly untrusted: string[] } {
  const own: RunLogComment[] = comments
    .filter((comment) => comment.user?.type === 'Bot' && sameLogin(comment.user.login, recorder))
    .map((comment) => ({
      id: comment.id ?? 0,
      body: comment.body ?? '',
      createdAt: comment.created_at ?? null,
      updatedAt: comment.updated_at ?? null,
      author: comment.user?.login ?? '',
    }));
  const { trusted, untrusted } = partitionTeamComments(own, [recorder]);
  const items: number[] = [];
  for (const comment of trusted) {
    const match = LINK_RECORD.exec(comment.body);
    const number = match?.[1] === undefined ? null : Number(match[1]);
    if (number !== null && !items.includes(number)) {
      items.push(number);
    }
  }
  const why = `it may have been edited and its edit history could not be fetched (${NO_GRAPHQL})`;
  return {
    items,
    untrusted: untrusted.map(
      () => `a comment of the team app on it may have been changed (${clip(why, 200)})`,
    ),
  };
}

/** `deleted_record_reason` in REST-only mode: any deleted comment may have been a record. */
async function deletedRecordReason(reads: GitHubLinkReads, number: number): Promise<string> {
  const events = await reads.events(number);
  if (!events.ok) {
    return (
      'its deleted comments could not be read, so a removed link record cannot be ruled out ' +
      `(GraphQL: ${clip(NO_GRAPHQL, 150)}; REST: ${clip(events.why, 150)})`
    );
  }
  const deletions = events.value.filter((event) => event.event === 'comment_deleted').length;
  return deletions > 0
    ? `${String(deletions)} comment(s) on it were deleted and only GraphQL, which could not be read ` +
        `(${clip(NO_GRAPHQL, 150)}), says whose, so a removed link record cannot be ruled out`
    : '';
}

const isDigits = (ref: string): boolean => /^[0-9]+$/.test(ref);

/** The issue the head branch names (`fix/412-…`) that no record links. */
function unlinkedBranchItem(pr: LinkPullRequest, items: readonly number[]): number | null {
  const ref = itemRefs(pr.headRef, '', '', true)[0];
  const number = ref !== undefined && isDigits(ref) ? Number(ref) : null;
  return number !== null && !items.includes(number) ? number : null;
}

/** The issues the title or body names after a closing keyword that no record links, keys skipped. */
function unlinkedTextItems(pr: LinkPullRequest, items: readonly number[]): number[] {
  const branch = itemRefs(pr.headRef, '', '', true);
  return itemRefs(pr.headRef, pr.title, pr.body)
    .filter((ref) => isDigits(ref) && !branch.includes(ref) && !items.includes(Number(ref)))
    .map(Number);
}

/**
 * The labels of the GitHub issues the team app linked the PR to, and why SECURITY is required when the links cannot
 * be trusted in full. The caller has already refused a project whose `project.yml` at the base says
 * `tracker: console`.
 */
export async function githubLinkedItems(
  pr: LinkPullRequest,
  recorder: LinkRecorder,
  reads: GitHubLinkReads,
  limits: LinkLimits,
): Promise<LinkedItems> {
  const n = String(pr.number);
  const failed = (why: string): LinkedItems => ({
    labels: [],
    reasons: [
      coded(
        'links-untrusted',
        `the items linked to PR #${n} have no trusted source outside a console job: ${why}: review required`,
      ),
    ],
  });
  if (recorder.kind === 'none') {
    return failed(recorder.why);
  }
  if (sameLogin(pr.authorLogin, recorder.login)) {
    return failed(`PR #${n} was opened by the team app, which also records the links`);
  }
  const comments = await reads.comments(pr.number);
  if (!comments.ok) {
    return failed(`its comments could not be read (${clip(comments.why, 200)})`);
  }
  const { items, untrusted } = recordedItems(comments.value, recorder.login);
  const firstUntrusted = untrusted[0];
  if (firstUntrusted !== undefined) {
    return failed(firstUntrusted);
  }
  const deleted = await deletedRecordReason(reads, pr.number);
  if (deleted !== '') {
    return failed(deleted);
  }
  const named = unlinkedBranchItem(pr, items);
  if (named !== null) {
    return {
      labels: [],
      reasons: [
        coded(
          'link-unrecorded',
          `PR #${n}'s head branch names #${String(named)}, which no link record covers (pr link-pr ${n}): review ` +
            'required',
        ),
      ],
    };
  }
  if (items.length === 0) {
    return {
      labels: [],
      reasons: [
        coded(
          'no-linked-item',
          `PR #${n} is linked to no item (pr link-pr ${n} records the link): review required`,
        ),
      ],
    };
  }
  if (items.length > limits.linkedIssues) {
    return {
      labels: [],
      reasons: [
        coded(
          'links-too-many',
          `PR #${n} is linked to more than ${String(limits.linkedIssues)} issues: review required`,
        ),
      ],
    };
  }
  const labels: string[] = [];
  const removed: SecurityReason[] = [];
  for (const number of items) {
    const issue = await reads.issue(number);
    if (!issue.ok) {
      return failed(`linked issue #${String(number)} could not be read (${clip(issue.why, 200)})`);
    }
    if ('pull_request' in issue.value) {
      return failed(`linked #${String(number)} is a pull request, not an issue`);
    }
    const current = (issue.value.labels ?? []).map((label) => label.name ?? '');
    labels.push(...current);
    if (!current.includes(SECURITY_LABEL)) {
      // A writer can take the label off a linked issue, or rename or delete it, instead of touching a record.
      const history = await reads.events(number);
      if (!history.ok) {
        return failed(
          `linked issue #${String(number)}'s label history could not be read (${clip(history.why, 200)})`,
        );
      }
      const names = history.value
        .filter((event) => event.event === 'labeled' || event.event === 'unlabeled')
        .map((event) => event.label?.name ?? '');
      if (names.some(isSecurityLabel)) {
        removed.push(
          coded(
            'security-label-removed',
            `linked issue #${String(number)} had the ${SECURITY_LABEL} label, which it no longer carries (removed, ` +
              'renamed or deleted): review required',
          ),
        );
      }
    }
  }
  const textItems = unlinkedTextItems(pr, items);
  if (textItems.length > limits.namedIssues) {
    return {
      labels,
      reasons: [
        ...removed,
        coded(
          'links-too-many',
          `PR #${n} names more than ${String(limits.namedIssues)} issues in its title or body: review required`,
        ),
      ],
    };
  }
  const unrecorded: SecurityReason[] = [];
  for (const number of textItems) {
    const issue = await reads.issue(number);
    if (!issue.ok) {
      return failed(
        `#${String(number)}, which its title or body names, could not be read (${clip(issue.why, 200)})`,
      );
    }
    // A pull request cannot be linked, so naming one demands no record.
    if (!('pull_request' in issue.value)) {
      unrecorded.push(
        coded(
          'link-unrecorded',
          `PR #${n} names #${String(number)} in its title or body, which no link record covers ` +
            `(pr link-pr ${n} --item ${String(number)}): review required`,
        ),
      );
    }
  }
  return { labels, reasons: [...removed, ...unrecorded] };
}
