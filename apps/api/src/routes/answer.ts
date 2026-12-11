import { withoutInvisibles } from '@shared/plain-text';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  ANSWER_LOOKUP_MAX_MS,
  ANSWER_REPLAY_WINDOW_MS,
  ANSWER_TEXT_MAX_LENGTH,
  decisionBindingOf,
  decisionRequestRefusal,
  isDecisionBindingRefusal,
  type AnswerCommand,
  type AnswerLookupResponse,
  type AnswerResponse,
  type DecidedQuestion,
  type DecisionBinding,
  type OwnerCategory,
  type OwnerDecisionRecord,
  type OwnerQuestionDto,
  type Section,
} from '@shared/contracts';
import {
  ANSWERS,
  GrammarError,
  allowedAnswers,
  answerComment,
  categoriesOf,
  decisionComment,
  isAnswerCommand,
  itemSectionOf,
  kindOf,
} from '@shared/owner-grammar';
import { problem, type ProblemInit, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { OwnerConnectionsRepo, OwnWritesRepo, type OwnWrite, type ProjectRow } from '@worker/db';
import { githubPath, type GitHubClient, type RepoName } from '@worker/github';
import { githubUrlOrNull, isTrustedAuthor, ownerQuestionsDtoOf } from '@worker/read-models';
import {
  isIssueEvent,
  isIssueEventsPage,
  ownerWriteGate,
  refuseServiceWrite,
  refuseServiceWriteOnRecheck,
} from '../auth/service-write-gate';
import type { ApiEnv } from '../env';
import type { ApiGitHub, GitHubConnection } from '../github';
import { jsonBody } from '../json-body';
import {
  alreadyAnswered,
  confirmationProblem,
  decidedQuestionsOf,
  isProblemInit,
  revisionProblem,
} from '../owner/decision-binding';
import { ownerWriter } from '../owner/owner-writer';
import { ANSWER_IN_PROGRESS, answerBodyHash, postOwnerAnswer } from '../owner/post-owner-answer';
import { findProject, projectNotFound, projectOwnerRefusal, repoOf } from '../projects/lookup';
import { repositoryClient } from '../projects/repository-checks';
import { wakeAfter } from '@worker/orchestration';
import { logOwnerAnswer, type PostedAnswer, type PostedIssue } from '../decision-log/log-owner-answer';

type Context = WorkerContext<ApiEnv>;

// Two strings of ANSWER_TEXT_MAX_LENGTH code units at up to 3 UTF-8 bytes each, JSON escapes, and the command.
const MAX_BODY_BYTES = 16 * 1024;
const ISSUE_NUMBER = /^[1-9][0-9]{0,9}$/;
const FIELDS: ReadonlySet<string> = new Set(['command', 'text', 'ownerSaid', 'decision', 'via']);

interface ParsedAnswer {
  readonly command: AnswerCommand;
  readonly text: string;
  readonly ownerSaid: string;
  /** #1323: the option card's binding; `null` on any other answer. */
  readonly decision: DecisionBinding | null;
  readonly via: 'web' | 'push';
}

interface GitHubIssue {
  readonly state: string;
  readonly labels: readonly unknown[];
  /** #1321: the body and its author decide whether a `needs:owner` issue asks owner questions. */
  readonly body?: unknown;
  readonly user?: unknown;
  readonly author_association?: unknown;
  readonly html_url?: unknown;
  readonly title?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIssue(value: unknown): value is GitHubIssue {
  return isRecord(value) && typeof value['state'] === 'string' && Array.isArray(value['labels']);
}

/** GitHub sends labels as objects; a label without a string name is not one the plugin could have set. */
function labelNames(issue: GitHubIssue): string[] {
  return issue.labels.flatMap((label) => {
    if (typeof label === 'string') {
      return [label];
    }
    return isRecord(label) && typeof label['name'] === 'string' ? [label['name']] : [];
  });
}

/**
 * The issue's inbox section as the read models give it (#1321): the labels, and for a `needs:owner` issue the owner
 * questions of a team-written body. A body GitHub did not send reads as empty, which keeps the labels' section.
 */
function liveSectionOf(issue: GitHubIssue, labels: readonly string[]): Section | null {
  return itemSectionOf(labels, kindOf(labels), bodyOf(issue), isIssueAuthorTrusted(issue));
}

function bodyOf(issue: GitHubIssue): string {
  return typeof issue.body === 'string' ? issue.body : '';
}

function isIssueAuthorTrusted(issue: GitHubIssue): boolean {
  const user = isRecord(issue.user) ? issue.user : {};
  return isTrustedAuthor({
    authorAssociation: String(issue.author_association),
    authorLogin: typeof user['login'] === 'string' ? user['login'] : null,
    authorType: typeof user['type'] === 'string' ? user['type'] : null,
  });
}

/**
 * The option card the owner sees on the live issue (#1323), exactly as the read models build it: a team-written
 * question's owner questions as bounded plain text, else `null`.
 */
function liveQuestionsOf(issue: GitHubIssue, section: Section | null): OwnerQuestionDto[] | null {
  return section === 'question' && isIssueAuthorTrusted(issue) ? ownerQuestionsDtoOf(bodyOf(issue)) : null;
}

/** The live labels of the issue, uncached: a stale set could accept a command or a write it no longer takes. */
async function readIssue(client: GitHubClient, repo: RepoName, number: number): Promise<GitHubIssue> {
  return client.getJson(githubPath`/repos/${repo}/issues/${number}`, isIssue);
}

/** `AnswerRequest`, or why not. Nothing of the input is echoed back. */
function parseAnswer(body: unknown): ParsedAnswer | string {
  if (!isRecord(body)) {
    return 'The body must be a JSON object with command and ownerSaid';
  }
  if (Object.keys(body).some((key) => !FIELDS.has(key))) {
    return 'Only command, text and ownerSaid may be sent';
  }
  const { command, text, ownerSaid, decision, via } = body;
  if (!isAnswerCommand(command)) {
    return 'command must be one of approve, reject, go, no-go, override, done';
  }
  if (text !== undefined && (typeof text !== 'string' || text.length > ANSWER_TEXT_MAX_LENGTH)) {
    return `text must be a string of at most ${ANSWER_TEXT_MAX_LENGTH} characters`;
  }
  if (typeof ownerSaid !== 'string' || ownerSaid.length > ANSWER_TEXT_MAX_LENGTH) {
    return `ownerSaid must be a string of at most ${ANSWER_TEXT_MAX_LENGTH} characters`;
  }
  if (via !== undefined && via !== 'web' && via !== 'push') {
    return 'via must be web or push';
  }
  const parsed = { command, text: text ?? '', ownerSaid, via: via ?? 'web' } as const;
  if (decision === undefined) {
    return { ...parsed, decision: null };
  }
  const binding = decisionBindingOf(decision);
  if (isDecisionBindingRefusal(binding)) {
    return `${binding.field}: ${binding.detail}`;
  }
  const refused = decisionRequestRefusal(command, parsed.text, binding);
  return refused === null ? { ...parsed, decision: binding } : `${refused.field}: ${refused.detail}`;
}

function invalid(c: Context, detail: string): Response {
  return problem(c, { type: 'validation', title: 'Invalid request', status: 422, detail });
}

function answered(
  c: Context,
  write: Pick<OwnWrite, 'commentId' | 'url'>,
  section: Section,
  command: AnswerCommand,
  replayed: boolean,
): Response {
  const body: AnswerResponse = { commentId: write.commentId, url: write.url, section, command, replayed };
  if (replayed) {
    c.header('Idempotent-Replayed', 'true');
  }
  c.header('Cache-Control', 'no-store');
  return c.json(body, replayed ? 200 : 201);
}

interface PreparedAnswer {
  readonly project: ProjectRow;
  readonly repo: RepoName;
  readonly number: number;
  readonly request: ParsedAnswer;
  readonly issue: GitHubIssue;
  readonly labels: readonly string[];
  readonly installation: GitHubConnection;
  readonly reader: GitHubClient;
}

interface ComposedAnswer {
  readonly section: Section;
  readonly body: string;
  /** #1323: the revision the answer binds to, recorded with the write; `null` for an answer without `decision`. */
  readonly revision: string | null;
  /** #1323: the comment the console already wrote with exactly this answer to this revision, to replay. */
  readonly previous: OwnWrite | null;
  /** #1327: what the comment records, for the decision log. */
  readonly posted: PostedAnswer;
}

function plainPosted(request: ParsedAnswer, revision: string | null): PostedAnswer {
  const { command, text, ownerSaid, via } = request;
  return { kind: 'plain', command, text, ownerSaid, via, revision };
}

/** The live issue as the decision log records it: plain facts, the title as GitHub sent it. */
function postedIssueOf(prepared: PreparedAnswer): PostedIssue {
  const { issue, number, labels } = prepared;
  return {
    number,
    title: typeof issue.title === 'string' ? withoutInvisibles(issue.title) : '',
    url: typeof issue.html_url === 'string' ? githubUrlOrNull(issue.html_url) : null,
    labels,
  };
}

/**
 * What the answer route and its lookup decide before they touch `own_writes`: the project, the request, the live
 * issue (uncached on purpose: a stale label set could accept a command the issue no longer takes, or let the service
 * identity past the fixture gate on an issue that just lost `e2e:fixture`) and the service identity's gate. Whether the
 * issue still takes the answer is `composeAnswer`'s; the lookup asks that only after `own_writes` (#266). A refusal is
 * the response to send.
 */
async function prepareAnswer<T extends ParsedAnswer>(
  c: Context,
  github: ApiGitHub,
  parse: (body: unknown) => T | string,
): Promise<(PreparedAnswer & { readonly request: T }) | Response> {
  // Not behind ownerOnlyMiddleware (the service identity may answer a fixture issue), so the identity's kind is
  // checked here first: anything but the owner or the service is refused before a project or GitHub read.
  const gate = ownerWriteGate(c);
  if (gate instanceof Response) {
    return gate;
  }
  const project = await findProject(c, c.req.param('slug') ?? '');
  if (project === null) {
    return projectNotFound(c);
  }
  const ownerRefusal = projectOwnerRefusal(c, project);
  if (ownerRefusal !== null) {
    return ownerRefusal;
  }
  const repo = repoOf(c, project);
  if (repo instanceof Response) {
    return repo;
  }
  const rawNumber = c.req.param('number') ?? '';
  if (!ISSUE_NUMBER.test(rawNumber)) {
    return invalid(c, 'The issue number must be a positive integer');
  }
  const number = Number(rawNumber);
  const request = parse(await jsonBody(c));
  if (typeof request === 'string') {
    return invalid(c, request);
  }

  const installation = await github.connect(c.env);
  const reader = repositoryClient(installation, repo);
  const issue = await readIssue(reader, repo, number);
  const labels = labelNames(issue);
  const refused = await refuseServiceWrite(c, labels, liveSectionOf(issue, labels), {
    labelHistory: async () =>
      reader.lastPage(
        githubPath`/repos/${repo}/issues/${number}/events?per_page=${100}`,
        isIssueEvent,
        (url) => isIssueEventsPage(url, repo, number),
      ),
    ownerUserId: async () =>
      (await new OwnerConnectionsRepo(c.env.DB).find(c.env.ENVIRONMENT))?.user_id ?? null,
  });
  if (refused !== null) {
    return refused;
  }
  return { project, repo, number, request, issue, labels, installation, reader };
}

function grammarRefusal(c: Context, error: GrammarError, section: Section | null): Response {
  return problem(c, {
    type: `answer-${error.code}`,
    title: 'The issue does not take this answer',
    status: 422,
    extensions: { section, allowed: allowedAnswers(section) },
  });
}

/** The comment of `compose`, or the grammar's refusal as the problem to send. */
function composedOrRefused(c: Context, section: Section | null, compose: () => string): string | Response {
  try {
    return compose();
  } catch (error: unknown) {
    if (error instanceof GrammarError) {
      return grammarRefusal(c, error, section);
    }
    throw error;
  }
}

/**
 * An answer that carries `decision` (#1323), judged on the live issue in this order, nothing written on a refusal:
 * the issue waits for nothing (422 `answer-not-waiting`); it holds no option card or another revision of it (409
 * `question-changed`); this revision was answered already (409 `already-answered`, unless this is that very comment,
 * which is replayed); a choice does not fit (422 `answer-choices-invalid`); a sensitive category lacks the
 * confirmation (422 `answer-confirmation-required`); then the grammar. An approve is written as `decisionComment`, a
 * reject as the plain `answerComment`, both bound to the revision.
 */
async function composeDecision(
  c: Context,
  prepared: PreparedAnswer,
  section: Section | null,
  decision: DecisionBinding,
  now: number,
): Promise<ComposedAnswer | Response> {
  const { issue, labels, request, project, number } = prepared;
  if (section === null) {
    return grammarRefusal(c, new GrammarError('not-waiting'), section);
  }
  const live = liveQuestionsOf(issue, section);
  const bound = await revisionProblem(live, decision.revision);
  if (isProblemInit(bound)) {
    return problem(c, bound);
  }
  const { revision } = bound;
  const categories = categoriesOf(labels);
  const choicesOf = (): DecidedQuestion[] | null | ProblemInit =>
    decision.choices === undefined ? null : decidedQuestionsOf(live ?? [], decision.choices);

  const previous = await new OwnWritesRepo(c.env.DB).findByRevision(project.repo, number, revision);
  if (previous !== null) {
    // Answered already: only this very answer is a replay, and anything else, valid or not, is refused as such.
    const again = await thisDecisionComment(prepared, section, decision, previous);
    return again !== null
      ? { section, body: again, revision, previous, posted: plainPosted(request, revision) }
      : problem(c, alreadyAnswered({ url: previous.url }, previous.createdAt));
  }
  const decided = choicesOf();
  if (isProblemInit(decided)) {
    return problem(c, decided);
  }
  const unconfirmed = confirmationProblem(categories, decision.confirmed);
  if (unconfirmed !== null) {
    return problem(c, unconfirmed);
  }
  const decidedAt = new Date(now).toISOString();
  const body = composedOrRefused(c, section, () =>
    decisionCommentOf(prepared, section, revision, categories, decided, decidedAt),
  );
  if (typeof body !== 'string') {
    return body;
  }
  const posted: PostedAnswer =
    decided === null
      ? plainPosted(request, revision)
      : { kind: 'record', record: decisionRecordOf(prepared, revision, categories, decided, decidedAt) };
  return { section, body, revision, previous: null, posted };
}

/** The record an approve on an option card writes (#1323). */
function decisionRecordOf(
  prepared: PreparedAnswer,
  revision: string,
  categories: readonly OwnerCategory[],
  decided: DecidedQuestion[],
  decidedAt: string,
): OwnerDecisionRecord {
  const { issue, request, project, number } = prepared;
  return {
    command: 'approve',
    questions: decided,
    ownerSaid: request.ownerSaid,
    categories,
    via: request.via,
    revision,
    decidedAt,
    item: {
      slug: project.slug,
      number,
      key: null,
      url: typeof issue.html_url === 'string' ? githubUrlOrNull(issue.html_url) : null,
    },
  };
}

/**
 * The comment an answer bound to `revision` writes at `decidedAt`. Throws GrammarError when the words do not fit. An
 * approve is the decision record; a reject keeps the plain comment, bound by `own_writes.revision`.
 */
function decisionCommentOf(
  prepared: PreparedAnswer,
  section: Section,
  revision: string,
  categories: readonly OwnerCategory[],
  decided: DecidedQuestion[] | null,
  decidedAt: string,
): string {
  return decided === null
    ? answerComment({ ...prepared.request, section, via: 'console' })
    : decisionComment(decisionRecordOf(prepared, revision, categories, decided, decidedAt));
}

/**
 * `previous`'s comment when it is this very answer, else `null`. `previous` is the comment the console wrote to this
 * revision, and it is this answer only when the request composed again
 * on the live issue with the write's own date, byte for byte (#1323 rework). The date is the write's, so a retry
 * across UTC midnight is still this answer; another answer to the revision — other choices, words or command — is
 * not, and neither is one the live issue can no longer compose (its questions, labels or section moved on). Never
 * claim a write the server cannot prove: the owner would be told a decision was recorded as they chose when it was not.
 */
async function thisDecisionComment(
  prepared: PreparedAnswer,
  section: Section | null,
  decision: DecisionBinding,
  previous: OwnWrite,
): Promise<string | null> {
  const { issue, labels, project, number } = prepared;
  if (section === null) {
    return null;
  }
  const live = liveQuestionsOf(issue, section);
  const bound = await revisionProblem(live, decision.revision);
  if (isProblemInit(bound) || live === null) {
    return null;
  }
  const decided = decision.choices === undefined ? null : decidedQuestionsOf(live, decision.choices);
  if (isProblemInit(decided)) {
    return null;
  }
  const again = commentOrNull(() =>
    decisionCommentOf(prepared, section, bound.revision, categoriesOf(labels), decided, previous.createdAt),
  );
  if (again === null) {
    return null;
  }
  const hash = await answerBodyHash({ registered: project.repo, number, body: again, kind: 'answer' });
  return hash === previous.bodyHash ? again : null;
}

/** The comment `compose` writes, or `null` when the grammar refuses it. */
function commentOrNull(compose: () => string): string | null {
  try {
    return compose();
  } catch (error: unknown) {
    if (error instanceof GrammarError) {
      return null;
    }
    throw error;
  }
}

/** The section and comment an answer composes to on the live issue, or the problem to send when it takes none. */
async function composeAnswer(
  c: Context,
  prepared: PreparedAnswer,
  now: number,
): Promise<ComposedAnswer | Response> {
  const { issue, labels, request } = prepared;
  if (issue.state !== 'open') {
    return problem(c, {
      type: 'issue-closed',
      title: 'The issue is closed',
      status: 409,
      detail: 'Nothing is waiting for an answer on a closed issue',
    });
  }
  const section = liveSectionOf(issue, labels);
  if (request.decision !== null) {
    return composeDecision(c, prepared, section, request.decision, now);
  }
  if (request.command === 'approve') {
    // #1323: the confirmation is a server rule. A plain approve on a money, legal, access or release option card would
    // read as «as recommended» without it; one on any other card keeps working until every client sends `decision`.
    const live = liveQuestionsOf(issue, section);
    const unconfirmed = live === null ? null : confirmationProblem(categoriesOf(labels), false);
    if (unconfirmed !== null) {
      return problem(c, unconfirmed);
    }
  }
  const body = composedOrRefused(c, section, () => answerComment({ ...request, section, via: 'console' }));
  if (body instanceof Response) {
    return body;
  }
  if (section === null) {
    // answerComment refuses a null section; this keeps the type narrow for the response.
    throw new Error('an answer was composed for an issue without a section');
  }
  return { section, body, revision: null, previous: null, posted: plainPosted(request, null) };
}

/**
 * The comment a past send of this answer carried, for the lookup on an issue that may have moved on since. The text
 * depends on the command and the words only, never on the section, so any section that takes the command composes
 * it; the live one is kept when it does, for the receipt's `section`. Null when the words or reason were refused.
 */
function composePastAnswer(prepared: PreparedAnswer): ComposedAnswer | null {
  const { issue, labels, request } = prepared;
  const live = liveSectionOf(issue, labels);
  const section =
    live !== null && allowedAnswers(live).includes(request.command)
      ? live
      : (Object.keys(ANSWERS) as Section[]).find((candidate) =>
          allowedAnswers(candidate).includes(request.command),
        );
  if (section === undefined) {
    return null;
  }
  try {
    return {
      section,
      body: answerComment({ ...request, section, via: 'console' }),
      revision: null,
      previous: null,
      posted: plainPosted(request, null),
    };
  } catch (error: unknown) {
    if (error instanceof GrammarError) {
      return null;
    }
    throw error;
  }
}

/** The receipt's section for an answer on an option card: the live one, else a question (what an option card is). */
function decisionReceiptOf(prepared: PreparedAnswer): Pick<ComposedAnswer, 'section'> {
  return { section: liveSectionOf(prepared.issue, prepared.labels) ?? 'question' };
}

interface ParsedLookup extends ParsedAnswer {
  readonly sentAgoMs: number;
}

/** `AnswerLookupRequest`, or why not: the answer's own fields as `parseAnswer` takes them, plus `sentAgoMs`. */
function parseLookup(body: unknown): ParsedLookup | string {
  if (!isRecord(body)) {
    return 'The body must be a JSON object with command, ownerSaid and sentAgoMs';
  }
  const { sentAgoMs, ...answer } = body;
  if (typeof sentAgoMs !== 'number' || !Number.isSafeInteger(sentAgoMs) || sentAgoMs < 0) {
    return 'sentAgoMs must be a non-negative integer';
  }
  if (sentAgoMs > ANSWER_LOOKUP_MAX_MS) {
    return `sentAgoMs must be at most ${ANSWER_LOOKUP_MAX_MS}`;
  }
  const parsed = parseAnswer(answer);
  return typeof parsed === 'string' ? parsed : { ...parsed, sentAgoMs };
}

/**
 * `POST /api/v1/projects/:slug/issues/:number/answer` (#10): the owner's answer to an issue in their inbox, written
 * as the plugin's `backlog answer` writes it, as the owner. Behind Access and CSRF like every `/api` route, and
 * owner-grade: the dev/stage CI service identity answers only on an issue the owner labelled `e2e:fixture` that is
 * not a release, a design or a question (#62, #193), decided on the live labels and the label's event history before
 * the owner token is touched, and the labels are read once more right before the comment is posted.
 * Subrequests: the owner's path is unchanged; the service identity adds one or two event reads and one label re-read
 * (plus one D1 read of the owner connection's pinned id, never its tokens).
 * Section and allowed commands come from the live issue, never from the client; nothing is written on any 4xx.
 * The write itself (replay, claim, comment, record) is `postOwnerAnswer`, shared with the batch route (#220).
 *
 * `POST …/answer/lookup` (#120) is the item re-read the console makes before it repeats an answer it first sent more
 * than the replay window ago (a response lost on the way back): the same live issue read and gate, then — instead of
 * a write — the comment the console already wrote with exactly this answer since it was first sent (`own_writes`,
 * `sentAgoMs` plus the replay window back, at most `ANSWER_LOOKUP_MAX_MS`), whatever the issue became since (#266);
 * only when none was written, the problems when the issue no longer takes the answer, or `null`. Nothing is written
 * or claimed; one GitHub read for the owner.
 */
export function createAnswerRoutes(github: ApiGitHub): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .post('/:slug/issues/:number/answer', bodyLimit({ maxSize: MAX_BODY_BYTES }), async (c) => {
      const prepared = await prepareAnswer(c, github, parseAnswer);
      if (prepared instanceof Response) {
        return prepared;
      }
      const { project, repo, number, request, installation, reader } = prepared;
      const composed = await composeAnswer(c, prepared, github.now());
      if (composed instanceof Response) {
        return composed;
      }
      const { section, body, revision } = composed;
      if (composed.previous !== null) {
        c.get('logger').info('owner answer replayed', { slug: project.slug, issue: number, decision: true });
        return answered(c, composed.previous, section, request.command, true);
      }
      const target = { repo, registered: project.repo, number, body, kind: 'answer' as const, revision };
      const outcome = await postOwnerAnswer(c, github, target, {
        writer: async () => ownerWriter(c.env, c.get('logger'), github, installation, target),
        recheck: async () =>
          refuseServiceWriteOnRecheck(c, async () => labelNames(await readIssue(reader, repo, number))),
        fields: {
          slug: project.slug,
          issue: number,
          command: request.command,
          identity: c.get('identity').kind,
          decision: request.decision !== null,
        },
      });
      switch (outcome.kind) {
        case 'written':
          await logOwnerAnswer(
            c,
            project,
            postedIssueOf(prepared),
            outcome.write,
            outcome.createdAt,
            composed.posted,
          );
          // #1035: an owner answer releases a console run waiting for it; a replay already woke it the first time.
          await wakeAfter(c.env.DB, c.get('logger'), project.slug, 'answer', new Date());
          return answered(c, outcome.write, section, request.command, false);
        case 'replayed':
          return answered(c, outcome.write, section, request.command, true);
        case 'in-progress':
          return problem(c, ANSWER_IN_PROGRESS);
        case 'refused':
          return outcome.response;
      }
    })
    .post('/:slug/issues/:number/answer/lookup', bodyLimit({ maxSize: MAX_BODY_BYTES }), async (c) => {
      const prepared = await prepareAnswer(c, github, parseLookup);
      if (prepared instanceof Response) {
        return prepared;
      }
      const { project, number, request } = prepared;
      // The receipt comes first (#266): a lost answer that landed stays a receipt after the team closed or relabelled
      // the issue; the state and grammar problems are for an answer nothing was written for. An answer on an option
      // card (#1323) is found by the revision it bound to, and is this request's only when it composes again to the
      // same bytes with its own date; another answer to that revision is 409 `already-answered` with its own link and
      // date, never this request's command or choices.
      const pastAnswer = request.decision === null ? composePastAnswer(prepared) : null;
      const past = request.decision === null ? pastAnswer : decisionReceiptOf(prepared);
      const since = new Date(github.now() - request.sentAgoMs - ANSWER_REPLAY_WINDOW_MS).toISOString();
      const writes = new OwnWritesRepo(c.env.DB);
      const bound =
        request.decision === null
          ? null
          : await writes.findByRevision(project.repo, number, request.decision.revision);
      if (
        request.decision !== null &&
        bound !== null &&
        (await thisDecisionComment(
          prepared,
          liveSectionOf(prepared.issue, prepared.labels),
          request.decision,
          bound,
        )) === null
      ) {
        c.get('logger').info('owner answer looked up', {
          slug: project.slug,
          issue: number,
          command: request.command,
          identity: c.get('identity').kind,
          found: false,
          answeredOtherwise: true,
        });
        return problem(c, alreadyAnswered({ url: bound.url }, bound.createdAt));
      }
      const write =
        request.decision !== null
          ? bound
          : pastAnswer === null
            ? null
            : await writes.findRecentByHash(
                project.repo,
                number,
                await answerBodyHash({
                  registered: project.repo,
                  number,
                  body: pastAnswer.body,
                  kind: 'answer',
                }),
                since,
              );
      if (write === null) {
        const composed = await composeAnswer(c, prepared, github.now());
        if (composed instanceof Response) {
          return composed;
        }
      }
      c.get('logger').info('owner answer looked up', {
        slug: project.slug,
        issue: number,
        command: request.command,
        identity: c.get('identity').kind,
        found: write !== null,
      });
      const response: AnswerLookupResponse = {
        answer:
          write === null || past === null
            ? null
            : {
                commentId: write.commentId,
                url: write.url,
                section: past.section,
                command: request.command,
                replayed: true,
              },
      };
      c.header('Cache-Control', 'no-store');
      return c.json(response, 200);
    });
}
