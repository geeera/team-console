import { CHAT_TAB_ENABLED, isValidSlug, type Section } from '@shared/contracts';
import { itemSectionOf, kindOf, ownerQuestionsOf, sectionOf } from '@shared/owner-grammar';
import {
  linkNotification,
  questionNotification,
  type PushLanguage,
  type PushNotification,
  type QuestionPushKind,
} from '@worker/push';
import { isTrustedAuthor } from '@worker/read-models';
import {
  addedLabelOf,
  commentOf,
  issueOf,
  pullRequestOf,
  workflowRunOf,
  type Envelope,
  type JsonObject,
} from '../github/payload';
import { PUSH_COPY, type CopyInput, type LinkPushKind } from './copy';

/** The registered project a delivery belongs to, as the mapping needs it. */
export interface MappedProject {
  readonly slug: string;
  readonly displayName: string;
  readonly language: PushLanguage;
}

/**
 * `urgent` (#221): still delivered while the project is snoozed, unless the owner muted urgent ones too — the team
 * paused itself, a release is ready, or a question on a `team:demo` issue (a release decision).
 */
export type MapResult =
  | { readonly kind: 'push'; readonly notification: PushNotification; readonly urgent: boolean }
  | { readonly kind: 'ignored'; readonly reason: 'no-notification' | 'untrusted-author' | 'snoozed' };

type SpaceSection = 'questions' | 'chat' | 'board' | 'demo';

const NO_NOTIFICATION: MapResult = { kind: 'ignored', reason: 'no-notification' };
const UNTRUSTED_AUTHOR: MapResult = { kind: 'ignored', reason: 'untrusted-author' };

/** The PM routine's reply marker (Sprint 02); anyone can type it, hence the author gate. */
export const PM_REPLY_MARKER = '<!-- pt-chat:pm -->';
const RUN_LOG_LABEL = 'team:run-log';
/** The plugin's label for demo and release decisions; a question carrying it is urgent (#221). */
export const DEMO_LABEL = 'team:demo';
const URGENT_KINDS: ReadonlySet<LinkPushKind> = new Set<LinkPushKind>(['team-paused', 'release-ready']);
/** #1323: the sections the owner decides, titled «… · нужно ваше решение»; any other waiting item keeps «нужен ваш ответ». */
const DECISION_SECTIONS: ReadonlySet<Section> = new Set<Section>(['question', 'design', 'release']);
const RELEASE_BASE = 'main';
const DEPLOY_WORKFLOW = 'deploy';
const ENVIRONMENT_OF_BRANCH: Readonly<Record<string, string>> = {
  main: 'production',
  stage: 'stage',
  dev: 'dev',
};

/** `/p/<slug>/<section>[#<n>]`: a same-origin path from the registry's slug and an integer, never payload text. */
export function deepLinkOf(slug: string, section: SpaceSection, number?: number): string {
  if (!isValidSlug(slug)) {
    throw new Error('a deep link needs a valid project slug');
  }
  return number === undefined ? `/p/${slug}/${section}` : `/p/${slug}/${section}#${String(number)}`;
}

/** `/settings/projects/<slug>`: the project's setup screen, where a lost installation is shown (#15). */
export function settingsLinkOf(slug: string): string {
  if (!isValidSlug(slug)) {
    throw new Error('a deep link needs a valid project slug');
  }
  return `/settings/projects/${slug}`;
}

/** A notification from the copy table; the url is built by the caller from the slug and integers only. */
export function linkNotificationOf(
  project: MappedProject,
  kind: LinkPushKind,
  url: string,
  input: Omit<CopyInput, 'project'> = {},
): PushNotification {
  const line = PUSH_COPY[project.language][kind];
  const copyInput: CopyInput = { project: project.displayName, ...input };
  return linkNotification({
    language: project.language,
    title: line.title(copyInput),
    body: line.body(copyInput),
    url,
  });
}

function push(
  project: MappedProject,
  kind: LinkPushKind,
  url: string,
  input?: Omit<CopyInput, 'project'>,
): MapResult {
  return {
    kind: 'push',
    notification: linkNotificationOf(project, kind, url, input),
    urgent: URGENT_KINDS.has(kind),
  };
}

/** Row 1: an issue that now waits for the owner — opened that way, or the label just added made it so. */
function mapIssues(project: MappedProject, action: string | null, payload: JsonObject): MapResult {
  if (action !== 'opened' && action !== 'labeled') {
    return NO_NOTIFICATION;
  }
  const issue = issueOf(payload);
  if (issue === null) {
    return NO_NOTIFICATION;
  }
  const isTrusted = isTrustedAuthor(issue.author);
  if (!isTrusted) {
    return UNTRUSTED_AUTHOR;
  }
  // The body counts as the console's read model counts it (#1321): a trusted `needs:owner` item with valid owner
  // questions is a question. Labels alone decide whether there is a push at all.
  const section = itemSectionOf(issue.labels, kindOf(issue.labels), issue.body, isTrusted);
  if (section === null) {
    return NO_NOTIFICATION;
  }
  if (action === 'labeled') {
    const added = addedLabelOf(payload);
    const before = issue.labels.filter((label) => label !== added);
    if (added === null || sectionOf(before, kindOf(before)) !== null) {
      return NO_NOTIFICATION;
    }
  }
  // `questionNotification` builds `/p/<slug>/questions#<n>` (and the recommended form) itself, from the slug and the
  // integer; the body decides only whether the button is there, none of its text reaches the payload.
  return {
    kind: 'push',
    notification: questionNotification({
      language: project.language,
      slug: project.slug,
      projectName: project.displayName,
      number: issue.number,
      issueTitle: issue.title,
      kind: questionPushKindOf(section),
      recommendedAction: hasRecommendedAction(section, issue.body),
    }),
    urgent: issue.labels.includes(DEMO_LABEL),
  };
}

function questionPushKindOf(section: Section): QuestionPushKind {
  return DECISION_SECTIONS.has(section) ? 'decision' : 'answer';
}

/**
 * #1323: «Как рекомендовано» only on the team's valid option card — a question by `itemSectionOf` (a trusted author;
 * an outsider's body never makes one) whose body reads as owner questions. A design, a release or an action item never
 * has it, nor does an invalid section: the console would show no option card to confirm.
 */
function hasRecommendedAction(section: Section, body: string): boolean {
  return section === 'question' && ownerQuestionsOf(body).kind === 'questions';
}

/** Rows 2 and 3: the PM's chat reply, or the run log saying the team paused (plugin `runstate`). */
function mapIssueComment(project: MappedProject, action: string | null, payload: JsonObject): MapResult {
  if (action !== 'created') {
    return NO_NOTIFICATION;
  }
  const comment = commentOf(payload);
  const issue = issueOf(payload);
  if (comment === null || issue === null) {
    return NO_NOTIFICATION;
  }
  if (!isTrustedAuthor(comment.author)) {
    return UNTRUSTED_AUTHOR;
  }
  if (comment.body.includes(PM_REPLY_MARKER)) {
    // `CHAT_TAB_ENABLED` (#203, on since #17) is the one switch for the chat tab, in the console's
    // `space-routes.ts` too; off, the push lands on the project's default section instead.
    const section = CHAT_TAB_ENABLED ? 'chat' : 'questions';
    return push(project, 'pm-reply', deepLinkOf(project.slug, section), {
      number: issue.number,
      title: issue.title,
    });
  }
  const firstLine = comment.body.split('\n', 1)[0] ?? '';
  if (issue.labels.includes(RUN_LOG_LABEL) && firstLine.includes('paused')) {
    return push(project, 'team-paused', deepLinkOf(project.slug, 'board'));
  }
  return NO_NOTIFICATION;
}

/** Row 4: the release PR into `main` is open and ready. */
function mapPullRequest(project: MappedProject, action: string | null, payload: JsonObject): MapResult {
  if (action !== 'opened' && action !== 'ready_for_review') {
    return NO_NOTIFICATION;
  }
  const pull = pullRequestOf(payload);
  if (pull === null) {
    return NO_NOTIFICATION;
  }
  if (!isTrustedAuthor(pull.author)) {
    return UNTRUSTED_AUTHOR;
  }
  if (pull.baseRef !== RELEASE_BASE) {
    return NO_NOTIFICATION;
  }
  return push(project, 'release-ready', deepLinkOf(project.slug, 'demo'), {
    number: pull.number,
    title: pull.title,
  });
}

/**
 * Row 5: the `deploy` workflow failed. A run has no author association; a run from a fork is someone else's code
 * and someone else's workflow file, so only runs of the repository itself count.
 */
function mapWorkflowRun(project: MappedProject, envelope: Envelope, payload: JsonObject): MapResult {
  if (envelope.action !== 'completed') {
    return NO_NOTIFICATION;
  }
  const run = workflowRunOf(payload);
  if (run === null) {
    return NO_NOTIFICATION;
  }
  const repo = envelope.repository?.fullName.toLowerCase();
  if (run.headRepository === null || run.headRepository.toLowerCase() !== repo) {
    return UNTRUSTED_AUTHOR;
  }
  if (run.name !== DEPLOY_WORKFLOW || run.conclusion !== 'failure') {
    return NO_NOTIFICATION;
  }
  const branch = run.headBranch ?? '';
  return push(project, 'deploy-failed', deepLinkOf(project.slug, 'board'), {
    environment: ENVIRONMENT_OF_BRANCH[branch] ?? branch,
  });
}

/**
 * Event → push (architect note on #12, the v1 table; every row is one test). Pure: no I/O, the caller has
 * already verified, deduped, routed and filtered own writes.
 */
export function mapEvent(
  project: MappedProject,
  event: string,
  envelope: Envelope,
  payload: JsonObject,
): MapResult {
  switch (event) {
    case 'issues':
      return mapIssues(project, envelope.action, payload);
    case 'issue_comment':
      return mapIssueComment(project, envelope.action, payload);
    case 'pull_request':
      return mapPullRequest(project, envelope.action, payload);
    case 'workflow_run':
      return mapWorkflowRun(project, envelope, payload);
    default:
      return NO_NOTIFICATION;
  }
}
