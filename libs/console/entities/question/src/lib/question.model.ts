import type {
  AnswerCommand,
  InboxItemDto,
  OwnerCategory,
  NeedsYouActionsDriftDto,
  NeedsYouBudgetStopDto,
  NeedsYouConcurrencyStopDto,
  NeedsYouDto,
  NeedsYouItemDto,
  NeedsYouOrchestrationWaitDto,
  NeedsYouProjectDto,
  NeedsYouProjectProblem,
  NeedsYouProjectRef,
  NeedsYouStalledJobDto,
  OwnerQuestionDto,
  QuestionContextDto,
  QuestionDto,
  QuestionsDto,
  Section,
  TeamRecommendation,
} from '@shared/contracts';
import {
  isDecisionRevision,
  isJobKind,
  isNeedsYouActionsDriftDto,
  isOrchestrationWaitReason,
  isUlid,
} from '@shared/contracts';
import { pageOnOrigin, type UncheckedUrl } from '@console/shared/utils';
import { ANSWERS, isAnswerCommand, isOwnerCategory, isTeamRecommendation } from '@shared/owner-grammar';

/**
 * One card the owner can answer, from either read model (#35): `GET /needs-you` (no body) or
 * `GET /projects/:slug/questions` (with the body). Every text field is untrusted issue text and is rendered as
 * plain text only; `url` is used only when it is on github.com.
 */
export interface QuestionItem {
  readonly project: NeedsYouProjectRef;
  readonly section: Section;
  readonly number: number;
  /**
   * The console tracker's key (`TC-310`) of a row-backed item, `null` (or absent) for a GitHub issue (#434). A keyed
   * item is answered with a decision (`POST …/items/:n/decisions`, #435) and linked to its task screen.
   */
  readonly key?: string | null;
  /** The open console ask a decision must name (#443); `null` when the item has none. */
  readonly askId?: number | null;
  readonly title: string;
  readonly url: string | null;
  readonly ask: string | null;
  /** `null` in "Needs you", which carries no bodies. */
  readonly body: string | null;
  readonly authorTrusted: boolean;
  readonly allowedCommands: readonly AnswerCommand[];
  /** From the item's `owner:*` label (#220); what a batch of approvals may take. */
  readonly category: OwnerCategory | null;
  /** The team's recommendation as the server read the answer line (#220). */
  readonly recommendation: TeamRecommendation | null;
  /** The body's fixed sections as plain text (#276); `null` for an outsider's item or a body without any. */
  readonly context: QuestionContextDto | null;
  /** The body's owner questions (#1321), bounded plain text; `null` (or absent) when it has none to show. */
  readonly ownerQuestions?: readonly OwnerQuestionDto[] | null;
  /**
   * #1323: the revision of `ownerQuestions` the server computed; an answer on the option card echoes it, so the server
   * can refuse it when the questions changed since this read. `null` (or absent) without questions.
   */
  readonly ownerQuestionsRevision?: string | null;
  /**
   * #1323: every owner decision the item is about (`categoriesOf`); the sensitive ones get a chip on the card and a
   * confirmation before an answer is written. Absent on items built before #1323 (tests, older fixtures): read as
   * `category` alone through `categoriesOfItem`.
   */
  readonly categories?: readonly OwnerCategory[];
}

/**
 * The owner questions an item shows (#1321): only a team item's, and only a question's — a release or design card
 * keeps its own answers. `null` when there are none.
 */
export function ownerQuestionsOfItem(
  item: Pick<QuestionItem, 'authorTrusted' | 'section' | 'ownerQuestions'>,
): readonly OwnerQuestionDto[] | null {
  const questions = item.authorTrusted && item.section === 'question' ? (item.ownerQuestions ?? null) : null;
  return questions !== null && questions.length > 0 ? questions : null;
}

/**
 * An option card (#1323): owner questions bound to a revision, answered by choosing one option per question. Never
 * for an outsider's item, and never without the revision the server must check the answer against.
 */
export function isOptionCard(item: QuestionItem): boolean {
  return (
    ownerQuestionsOfItem(item) !== null &&
    typeof item.ownerQuestionsRevision === 'string' &&
    item.allowedCommands.includes('approve')
  );
}

/** The item's categories: the server's list, else the one `category` an older read carried. */
export function categoriesOfItem(
  item: Pick<QuestionItem, 'category' | 'categories'>,
): readonly OwnerCategory[] {
  return item.categories ?? (item.category === null ? [] : [item.category]);
}

/** A project whose inbox "Needs you" could not read; the others are still listed. */
export interface QuestionProjectProblem {
  readonly project: NeedsYouProjectRef;
  readonly problem: NeedsYouProjectProblem;
}

/**
 * A project whose security setup is not done (`team.reviewer_logins` empty, #205): the owner checklist on GitHub,
 * or `null` when the server's link is not a github.com page.
 */
export interface QuestionProjectSetup {
  readonly project: NeedsYouProjectRef;
  readonly url: string | null;
}

/** A team the month's budget stopped (#684): its one "Budget used up" row. */
export interface QuestionBudgetStop extends NeedsYouBudgetStopDto {
  readonly project: NeedsYouProjectRef;
  /**
   * The project's own pause (#739), from `NeedsYouProjectDto.paused`: whether it holds regardless of the budget.
   * `stoppedAt === null` together with this `true` means an owner's pause (or another non-budget pause) is what
   * refuses the claim, not the budget alone, so Raise and Resume must not promise a restart.
   */
  readonly paused: boolean;
  /** Whether this identity may use the row's two actions (#735), from `NeedsYouProjectDto.canManage`. */
  readonly canManage: boolean;
}

/** A project whose queued jobs its account's entitlement keeps from starting (#746, `max_concurrency: 0`). */
export interface QuestionConcurrencyStop extends NeedsYouConcurrencyStopDto {
  readonly project: NeedsYouProjectRef;
}

/** An Actions project whose workflow drifted (#874), as last stored; the row leads to its Actions setup page. */
export interface QuestionActionsDrift extends NeedsYouActionsDriftDto {
  readonly project: NeedsYouProjectRef;
}

/** A console run that waits for the owner (#1035): the row says why and offers Continue. */
export interface QuestionOrchestrationWait extends NeedsYouOrchestrationWaitDto {
  readonly project: NeedsYouProjectRef;
}

/** A Run-now orchestrator job the runner's stall watcher gave up on (#1320): the row offers Run again. */
export interface QuestionStalledJob extends NeedsYouStalledJobDto {
  readonly project: NeedsYouProjectRef;
}

export interface NeedsYouView {
  readonly items: readonly QuestionItem[];
  /** Slugs whose inbox was read in this response; answers for other projects are left alone. */
  readonly readSlugs: readonly string[];
  readonly problems: readonly QuestionProjectProblem[];
  readonly setups: readonly QuestionProjectSetup[];
  readonly budgetStops: readonly QuestionBudgetStop[];
  readonly concurrencyStops: readonly QuestionConcurrencyStop[];
  readonly actionsDrifts: readonly QuestionActionsDrift[];
  readonly orchestrationWaits: readonly QuestionOrchestrationWait[];
  readonly stalledJobs: readonly QuestionStalledJob[];
  readonly omitted: readonly NeedsYouProjectRef[];
  /**
   * #1323: projects whose items this caller may not answer (`canManage: false`, a member of the account): their cards
   * are read-only. A hint only; the answer routes refuse a member on their own.
   */
  readonly readOnlySlugs: readonly string[];
}

const SECTIONS: ReadonlySet<string> = new Set(Object.keys(ANSWERS));
const GITHUB_PREFIX = 'https://github.com/';
const GITHUB_ORIGIN = 'https://github.com';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSection(value: unknown): value is Section {
  return typeof value === 'string' && SECTIONS.has(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

const CONTEXT_TEXTS = ['summary', 'question', 'why', 'ifApproved', 'ifRejected', 'costAndRisk'] as const;

function isQuestionContext(value: unknown): value is QuestionContextDto {
  return (
    isRecord(value) &&
    typeof value['structured'] === 'boolean' &&
    CONTEXT_TEXTS.every((key) => isNullableString(value[key]))
  );
}

const OPTION_LETTER = /^[a-h]$/;

function isOwnerQuestionOption(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value['letter'] === 'string' &&
    OPTION_LETTER.test(value['letter']) &&
    typeof value['text'] === 'string' &&
    typeof value['recommended'] === 'boolean'
  );
}

/** The server's shape (#1321), checked again: exactly one recommended option per question, or nothing is shown. */
function isOwnerQuestions(value: unknown): value is OwnerQuestionDto[] {
  return (
    Array.isArray(value) &&
    value.every(
      (question: unknown) =>
        isRecord(question) &&
        typeof question['number'] === 'number' &&
        Number.isSafeInteger(question['number']) &&
        question['number'] > 0 &&
        typeof question['text'] === 'string' &&
        Array.isArray(question['options']) &&
        question['options'].length >= 2 &&
        question['options'].every(isOwnerQuestionOption) &&
        question['options'].filter((option: unknown) => isRecord(option) && option['recommended'] === true)
          .length === 1,
    )
  );
}

function isProjectRef(value: unknown): value is NeedsYouProjectRef {
  return (
    isRecord(value) &&
    typeof value['slug'] === 'string' &&
    value['slug'] !== '' &&
    typeof value['name'] === 'string'
  );
}

function isCommandList(value: unknown): value is AnswerCommand[] {
  return Array.isArray(value) && value.every(isAnswerCommand);
}

function isInboxItem(value: unknown): value is InboxItemDto {
  return (
    isRecord(value) &&
    isSection(value['section']) &&
    typeof value['number'] === 'number' &&
    Number.isSafeInteger(value['number']) &&
    value['number'] > 0 &&
    // The same Worker serves the app and the API, so every API this app meets sends `key` (#434, #443).
    isNullableString(value['key']) &&
    // #435: absent from a server that predates it, which also never asked for one.
    (value['askId'] === undefined ||
      value['askId'] === null ||
      (typeof value['askId'] === 'number' && Number.isSafeInteger(value['askId']) && value['askId'] > 0)) &&
    typeof value['title'] === 'string' &&
    isNullableString(value['url']) &&
    isNullableString(value['ask']) &&
    typeof value['authorTrusted'] === 'boolean' &&
    (value['category'] === null || isOwnerCategory(value['category'])) &&
    (value['recommendation'] === null || isTeamRecommendation(value['recommendation'])) &&
    // Absent from a server that predates #276: the card then shows what it showed before.
    (value['context'] === undefined || value['context'] === null || isQuestionContext(value['context'])) &&
    // Absent when the item asks no owner questions (#1321), and from a server that predates it.
    (value['ownerQuestions'] === undefined ||
      value['ownerQuestions'] === null ||
      isOwnerQuestions(value['ownerQuestions'])) &&
    (value['ownerQuestionsRevision'] === undefined || isDecisionRevision(value['ownerQuestionsRevision'])) &&
    (value['categories'] === undefined ||
      (Array.isArray(value['categories']) && value['categories'].every(isOwnerCategory)))
  );
}

/**
 * The answer binding of an item (#1323): its questions with the revision they were read at, or nothing. Questions
 * without a revision (a server that predates #1323) are shown but never sent as a decision.
 */
function bindingOf(item: InboxItemDto): Pick<QuestionItem, 'ownerQuestions' | 'ownerQuestionsRevision'> {
  const questions = item.ownerQuestions ?? null;
  return {
    ownerQuestions: questions,
    ownerQuestionsRevision: questions === null ? null : (item.ownerQuestionsRevision ?? null),
  };
}

function isNeedsYouItem(value: unknown): value is NeedsYouItemDto {
  return (
    isInboxItem(value) &&
    isRecord(value) &&
    isProjectRef(value['project']) &&
    isCommandList(value['allowedCommands'])
  );
}

function isQuestion(value: unknown): value is QuestionDto {
  return (
    isInboxItem(value) &&
    isRecord(value) &&
    typeof value['body'] === 'string' &&
    isCommandList(value['allowedCommands'])
  );
}

function isProjectProblem(value: unknown): value is NeedsYouProjectProblem {
  return (
    isRecord(value) &&
    typeof value['type'] === 'string' &&
    typeof value['title'] === 'string' &&
    typeof value['status'] === 'number'
  );
}

const isDollars = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

function isBudgetStop(value: unknown): value is NeedsYouBudgetStopDto {
  return (
    isRecord(value) &&
    typeof value['month'] === 'string' &&
    /^\d{4}-\d{2}$/.test(value['month']) &&
    // #1419: a member's row carries no spend at all; a present one must still be dollars.
    (!('spentUsd' in value) || isDollars(value['spentUsd'])) &&
    // #1428: nor the budget; a present one must still be dollars.
    (!('budgetUsd' in value) || isDollars(value['budgetUsd'])) &&
    (value['stoppedAt'] === null || typeof value['stoppedAt'] === 'string')
  );
}

function isConcurrencyStop(value: unknown): value is NeedsYouConcurrencyStopDto {
  return isRecord(value) && Number.isSafeInteger(value['queuedJobs']) && (value['queuedJobs'] as number) >= 1;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function isStall(value: unknown): value is { readonly nudges: number } {
  return isRecord(value) && isCount(value['nudges']);
}

function isOrchestrationWait(value: unknown): value is NeedsYouOrchestrationWaitDto {
  return (
    isRecord(value) &&
    isUlid(value['runId']) &&
    Number.isSafeInteger(value['steps']) &&
    (value['steps'] as number) >= 1 &&
    isOrchestrationWaitReason(value['reason']) &&
    typeof value['since'] === 'string' &&
    // Absent from a server that predates #1320 S2, and from every wait the stall watcher did not escalate.
    (value['stall'] === undefined || isStall(value['stall']))
  );
}

function isStalledJob(value: unknown): value is NeedsYouStalledJobDto {
  return (
    isRecord(value) &&
    isUlid(value['jobId']) &&
    isJobKind(value['kind']) &&
    isCount(value['nudges']) &&
    typeof value['since'] === 'string' &&
    Number.isFinite(Date.parse(value['since']))
  );
}

function isNeedsYouProject(value: unknown): value is NeedsYouProjectDto {
  return (
    isProjectRef(value) &&
    isRecord(value) &&
    (value['problem'] === null || isProjectProblem(value['problem'])) &&
    // Absent from a server that predates #684, and from every project the budget has not stopped.
    (value['budgetStop'] === undefined || isBudgetStop(value['budgetStop'])) &&
    // Absent from a server that predates #746, and from every project whose account may run a job.
    (value['concurrencyStop'] === undefined || isConcurrencyStop(value['concurrencyStop'])) &&
    // Absent from a server that predates #874, from a project with no drift, and for a caller who cannot manage it.
    (value['actionsDrift'] === undefined || isNeedsYouActionsDriftDto(value['actionsDrift'])) &&
    // Absent from a server that predates #1035, and from every project whose console run does not wait for the owner.
    (value['orchestrationWait'] === undefined || isOrchestrationWait(value['orchestrationWait'])) &&
    // Absent from a server that predates #1320 S2, from a project with no stalled job, and for a member.
    (value['stalledJob'] === undefined || isStalledJob(value['stalledJob']))
  );
}

export function isNeedsYouDto(value: unknown): value is NeedsYouDto {
  return (
    isRecord(value) &&
    Array.isArray(value['items']) &&
    value['items'].every(isNeedsYouItem) &&
    Array.isArray(value['projects']) &&
    value['projects'].every(isNeedsYouProject) &&
    Array.isArray(value['omittedProjects']) &&
    value['omittedProjects'].every(isProjectRef)
  );
}

export function isQuestionsDto(value: unknown): value is QuestionsDto {
  return isRecord(value) && Array.isArray(value['items']) && value['items'].every(isQuestion);
}

/**
 * The server already allows only github.com links (`githubUrlOrNull`); the client does not take that on trust, and
 * reads the URL with the parser rather than by its prefix (#1423 S9b).
 */
export function safeGitHubUrl(url: string | UncheckedUrl | null): string | null {
  return pageOnOrigin(url, GITHUB_ORIGIN);
}

// `owner/name` as the registry stores it (#15): GitHub's login and repository-name characters only.
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

/**
 * The issue's page on GitHub from the project registry's `repo` and an issue number, or null. For an item the read
 * model no longer lists (answered or closed meanwhile): the repository comes from the server, the number is an
 * integer, and nothing of a URL fragment or route is copied into the link.
 */
export function githubIssueUrlOf(repo: string, number: number): string | null {
  if (!REPO.test(repo) || !Number.isSafeInteger(number) || number < 1) {
    return null;
  }
  const url = new URL(`/${repo}/issues/${String(number)}`, GITHUB_PREFIX);
  return url.origin === 'https://github.com' ? url.href : null;
}

/**
 * The commands a card offers: the server's list, but only those the owner grammar allows for the section, so a
 * card never offers an answer the endpoint would refuse with `answer-not-allowed`.
 */
function offeredCommands(section: Section, allowed: readonly AnswerCommand[]): readonly AnswerCommand[] {
  const grammar = ANSWERS[section];
  return allowed.filter((command) => grammar.includes(command));
}

export function needsYouViewOf(dto: NeedsYouDto): NeedsYouView {
  return {
    items: dto.items.map((item) => ({
      project: { slug: item.project.slug, name: item.project.name },
      section: item.section,
      number: item.number,
      key: item.key,
      askId: item.askId ?? null,
      title: item.title,
      url: safeGitHubUrl(item.url),
      ask: item.ask,
      body: null,
      authorTrusted: item.authorTrusted,
      allowedCommands: offeredCommands(item.section, item.allowedCommands),
      category: item.category,
      recommendation: item.recommendation,
      context: item.context ?? null,
      ...bindingOf(item),
      categories: item.categories ?? (item.category === null ? [] : [item.category]),
    })),
    readSlugs: dto.projects.filter((project) => project.problem === null).map((project) => project.slug),
    problems: dto.projects.flatMap((project) =>
      project.problem === null
        ? []
        : [{ project: { slug: project.slug, name: project.name }, problem: project.problem }],
    ),
    // Only `true` counts: the guard leaves `setup` unchecked, so a malformed value never invents a warning.
    setups: dto.projects.flatMap((project) =>
      project.setup === true && project.problem === null
        ? [
            {
              project: { slug: project.slug, name: project.name },
              url: typeof project.setupUrl === 'string' ? safeGitHubUrl(project.setupUrl) : null,
            },
          ]
        : [],
    ),
    budgetStops: dto.projects.flatMap((project) =>
      project.budgetStop === undefined
        ? []
        : [
            {
              project: { slug: project.slug, name: project.name },
              month: project.budgetStop.month,
              ...(project.budgetStop.spentUsd === undefined ? {} : { spentUsd: project.budgetStop.spentUsd }),
              ...(project.budgetStop.budgetUsd === undefined
                ? {}
                : { budgetUsd: project.budgetStop.budgetUsd }),
              stoppedAt: project.budgetStop.stoppedAt,
              // Only `true` counts (the guard leaves `paused` unchecked, as it does `setup`): a malformed value
              // never invents a pause the row did not get from the server.
              paused: project.paused === true,
              // Absent or malformed reads as `true` (a server that predates #735): today's behaviour, never a
              // tighter restriction the server did not ask for.
              canManage: project.canManage !== false,
            },
          ],
    ),
    concurrencyStops: dto.projects.flatMap((project) =>
      project.concurrencyStop === undefined
        ? []
        : [
            {
              project: { slug: project.slug, name: project.name },
              queuedJobs: project.concurrencyStop.queuedJobs,
            },
          ],
    ),
    actionsDrifts: dto.projects.flatMap((project) =>
      project.actionsDrift === undefined
        ? []
        : [
            {
              project: { slug: project.slug, name: project.name },
              drift: project.actionsDrift.drift,
              checkedAt: project.actionsDrift.checkedAt,
            },
          ],
    ),
    orchestrationWaits: dto.projects.flatMap((project) =>
      project.orchestrationWait === undefined
        ? []
        : [{ project: { slug: project.slug, name: project.name }, ...project.orchestrationWait }],
    ),
    stalledJobs: dto.projects.flatMap((project) =>
      project.stalledJob === undefined
        ? []
        : [
            {
              project: { slug: project.slug, name: project.name },
              jobId: project.stalledJob.jobId,
              kind: project.stalledJob.kind,
              nudges: project.stalledJob.nudges,
              since: project.stalledJob.since,
            },
          ],
    ),
    omitted: dto.omittedProjects,
    readOnlySlugs: dto.projects
      .filter((project) => project.canManage === false)
      .map((project) => project.slug),
  };
}

export function projectQuestionsOf(project: NeedsYouProjectRef, dto: QuestionsDto): QuestionItem[] {
  return dto.items.map((item) => ({
    project: { slug: project.slug, name: project.name },
    section: item.section,
    number: item.number,
    key: item.key,
    askId: item.askId ?? null,
    title: item.title,
    url: safeGitHubUrl(item.url),
    ask: item.ask,
    body: item.body,
    authorTrusted: item.authorTrusted,
    allowedCommands: offeredCommands(item.section, item.allowedCommands),
    category: item.category,
    recommendation: item.recommendation,
    context: item.context ?? null,
    ...bindingOf(item),
    categories: item.categories ?? (item.category === null ? [] : [item.category]),
  }));
}
