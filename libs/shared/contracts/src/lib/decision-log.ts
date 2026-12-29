import type { AnswerCommand } from './answer';
import type { OwnerCategory } from './batch-answer';
import { isCount, isNullable, isOneOf, isString, isTimestamp } from './guards';
import {
  isDecisionRevision,
  type ChatDecisionChannel,
  type DecidedQuestion,
  type DecisionChannel,
} from './owner-decision';
import { isValidSlug } from './project-slug';
import { InputError, checked, isRecord, type InputCheck } from './tracker/inputs';
import { ASK_CATEGORIES, isAskCategory } from './tracker/vocabulary';

/**
 * The decision log (#1327): every owner decision of every project, in both tracker modes, searchable, append-only and
 * never trimmed. Slice 1 stores and captures; the read API (slice 2), the screen (slice 3), the import (slice 4) and
 * «Заменено» (slice 5) build on these shapes. An entry records history: nothing reads it to authorise anything.
 */

/**
 * How the decision was written down: `tracker` (a console-tracker `owner_decisions` row), `decision` (the console's
 * option-card record), `head-only` (the hub's `/<command> — owner (…): «words»`), `legacy` (an `answerComment`
 * trailer), `plain` (a command typed on GitHub, or the console's plain answer captured as it was written).
 */
export type DecisionLogForm = 'tracker' | 'decision' | 'head-only' | 'legacy' | 'plain';
export const DECISION_LOG_FORMS: readonly DecisionLogForm[] = Object.freeze([
  'tracker',
  'decision',
  'head-only',
  'legacy',
  'plain',
]);

/** Where it came from: the console (`web`, `push`), a comment typed on GitHub (`github`), the one-time import. */
export type DecisionLogVia = 'web' | 'push' | 'github' | 'import';
export const DECISION_LOG_VIA: readonly DecisionLogVia[] = Object.freeze(['web', 'push', 'github', 'import']);

/** The channel an entry stores. */
export type DecisionLogChannel = DecisionChannel | 'other';
/** The channel an entry shows: `chat` is derived from the chat action behind the decision (#1553), never stored. */
export type DecisionLogEntryChannel = DecisionLogChannel | ChatDecisionChannel;

export const DECISION_LOG_PAGE_MAX = 50;
/** The search query's bounds, in code points and in terms after normalisation. */
export const DECISION_LOG_QUERY_MAX = 200;
export const DECISION_LOG_TERMS_MAX = 12;
/** The stored owner's words and reason, in code points; a longer text is cut and marked `textTruncated`. */
export const DECISION_LOG_TEXT_MAX = 2000;
/** The stored item title, in code points. */
export const DECISION_LOG_TITLE_MAX = 300;

/**
 * Whether «who decided» is backed by an identity (#1402): `verified` when the writer bound a user (`users.id` or the
 * GitHub numeric id); `unverified` when it could not, e.g. a console-tracker decision made through a non-user door or
 * backfilled from before the log. The login of an unverified entry is a display placeholder, never a claim.
 */
export type DecisionLogProvenance = 'verified' | 'unverified';
export const DECISION_LOG_PROVENANCES: readonly DecisionLogProvenance[] = Object.freeze([
  'verified',
  'unverified',
]);

/**
 * The other end of a «Заменено» link, an entry the caller sees (so its words may be shown too, #1441). `ownerSaid`
 * is the stored plain text of that entry, exactly as its own row would give it to this caller.
 */
export interface DecisionLogRef {
  readonly id: number;
  readonly decidedAt: string;
  readonly ownerSaid: string;
}

export interface DecisionLogEntryDto {
  readonly id: number;
  readonly project: { readonly slug: string; readonly displayName: string };
  readonly item: {
    readonly number: number;
    readonly key: string | null;
    readonly title: string;
    readonly url: string | null;
  };
  readonly epic: { readonly number: number } | null;
  readonly kind: OwnerCategory | null;
  readonly categories: readonly OwnerCategory[];
  readonly command: AnswerCommand;
  readonly form: DecisionLogForm;
  readonly ownerSaid: string;
  readonly text: string;
  readonly textTruncated: boolean;
  readonly questions: readonly DecidedQuestion[] | null;
  readonly revision: string | null;
  readonly decidedBy: {
    readonly kind: 'owner' | 'approver';
    readonly login: string;
    readonly provenance: DecisionLogProvenance;
  };
  readonly decidedAt: string;
  readonly via: DecisionLogVia;
  readonly channel: DecisionLogEntryChannel | null;
  /** With `channel: 'chat'`: the owner message the PM's card cited; absent otherwise. */
  readonly chatMessageId?: string;
  readonly imported: boolean;
  readonly sourceUrl: string | null;
  readonly supersededBy: readonly DecisionLogRef[];
  readonly supersedes: readonly DecisionLogRef[];
  /**
   * Replaced by a later entry the caller may not see (#1327 UX TD4): the «Заменено» mark without a link. Nothing of the
   * later entry is given, not even its id; `supersededBy` holds only entries the caller sees.
   */
  readonly supersededByHidden: boolean;
  /**
   * When the GitHub comment behind the entry was last edited after it was recorded (#1445), else `null`. The entry
   * keeps the words as first written; this is an append-only marker («изменено после решения»), never an update.
   */
  readonly editedAfter: string | null;
}

/**
 * `next` is `${decidedAt}/${id}` of the last entry, or `null` on the last page. `prev` is the same of the first entry
 * when newer entries exist before this page (a `focus` read that starts at an older entry, or a `before` read that did
 * not reach the newest), else `null`: `before=<prev>` reads them. `total` counts every entry the read's filters match
 * for this caller, across all pages; hidden entries are never in it.
 */
export interface DecisionLogListDto {
  readonly decisions: readonly DecisionLogEntryDto[];
  readonly next: string | null;
  readonly prev: string | null;
  readonly total: number;
}

/** A keyset position: the entries strictly older than this one, in `decidedAt DESC, id DESC` order. */
export interface DecisionLogCursor {
  readonly decidedAt: string;
  readonly id: number;
}

/**
 * `GET /api/v1/decisions`'s query, checked for shape only: whether `project` is in reach, whether `kind` is the
 * caller's to filter on and what `q` normalises to are the route's.
 */
export interface DecisionLogQuery {
  readonly project: string | null;
  /** An epic's number, `'none'` for entries outside any epic, or `null`: no epic filter. */
  readonly epic: number | 'none' | null;
  /** One item's number of `project` (the task screen's «В журнале»). */
  readonly item: number | null;
  /** A kind, `'none'` for entries with no kind (an owner's filter: a member never sees one), or `null`. */
  readonly kind: OwnerCategory | typeof DECISION_LOG_NO_KIND | null;
  /** Trimmed; `null` when absent or blank (no search). */
  readonly q: string | null;
  readonly after: DecisionLogCursor | null;
  /** The entries strictly newer than this one (a page's `prev`), nearest first in the usual newest-first order. */
  readonly before: DecisionLogCursor | null;
  /**
   * An entry to open the log at (a «Заменено» link): the first page when it holds the entry, else a page starting at
   * it with `prev` set. Unfiltered: never combined with a filter, a search, `after` or `before`.
   */
  readonly focus: number | null;
  readonly limit: number;
}

/** The `epic` value that asks for entries outside any epic (the filter's «Без эпика»). */
export const DECISION_LOG_NO_EPIC = 'none';
/** The `kind` value that asks for entries with no kind (the owner's «Без вида»). */
export const DECISION_LOG_NO_KIND = 'none';

const DECISION_LOG_QUERY_NAMES: readonly string[] = [
  'project',
  'epic',
  'item',
  'kind',
  'q',
  'after',
  'before',
  'focus',
  'limit',
];
/** An item or epic number: a positive integer, the tracker's and GitHub's both. */
const POSITIVE = /^[1-9][0-9]{0,9}$/;
const ITEM_NUMBER_MAX = 2_147_483_647;
/** An entry id as the cursor carries it: a positive SQLite rowid. */
const ROW_ID = /^[1-9][0-9]{0,15}$/;
// An instant as the log stores it (GitHub's `created_at`, the console's `toISOString`): UTC, optional fraction.
const INSTANT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$/;

function positiveOf(field: string, raw: string, max: number): number {
  const value = POSITIVE.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value > max) {
    throw new InputError(field, `${field} must be an integer from 1 to ${String(max)}`);
  }
  return value;
}

/** `next` of a page as `after` takes it back, or `null` for anything else. */
export function decisionLogCursorOf(raw: string): DecisionLogCursor | null {
  const slash = raw.lastIndexOf('/');
  const decidedAt = raw.slice(0, slash);
  const id = raw.slice(slash + 1);
  if (slash < 0 || !INSTANT.test(decidedAt) || !Number.isFinite(Date.parse(decidedAt)) || !ROW_ID.test(id)) {
    return null;
  }
  const value = Number(id);
  return Number.isSafeInteger(value) ? { decidedAt, id: value } : null;
}

export function decisionLogCursorText(cursor: DecisionLogCursor): string {
  return `${cursor.decidedAt}/${String(cursor.id)}`;
}

/**
 * `GET /api/v1/decisions`'s query (422 `query-invalid` with `field`): every parameter known and given once, an epic
 * number and `item` only with `project`, `focus` alone (with `limit` at most), `after` or `before` but not both, `q` at most `DECISION_LOG_QUERY_MAX` code points, `limit` 1–`DECISION_LOG_PAGE_MAX`.
 */
export function checkDecisionLogQuery(
  params: Iterable<readonly [string, string]>,
): InputCheck<DecisionLogQuery> {
  return checked(() => {
    const values = new Map<string, string>();
    for (const [name, value] of params) {
      if (!DECISION_LOG_QUERY_NAMES.includes(name)) {
        throw new InputError(name, `${name} is not a parameter of this read`);
      }
      if (values.has(name)) {
        throw new InputError(name, `${name} is given more than once`);
      }
      values.set(name, value);
    }
    const project = values.get('project') ?? null;
    if (project !== null && !isValidSlug(project)) {
      throw new InputError('project', 'project must be a project slug');
    }
    const rawEpic = values.get('epic');
    const epic =
      rawEpic === undefined
        ? null
        : rawEpic === DECISION_LOG_NO_EPIC
          ? DECISION_LOG_NO_EPIC
          : positiveOf('epic', rawEpic, ITEM_NUMBER_MAX);
    if (typeof epic === 'number' && project === null) {
      // An epic number names an item of one project.
      throw new InputError('epic', 'epic needs a project');
    }
    const rawItem = values.get('item');
    const item = rawItem === undefined ? null : positiveOf('item', rawItem, ITEM_NUMBER_MAX);
    if (item !== null && project === null) {
      throw new InputError('item', 'item needs a project');
    }
    const rawFocus = values.get('focus');
    const focus = rawFocus === undefined ? null : positiveOf('focus', rawFocus, Number.MAX_SAFE_INTEGER);
    const besideFocus = [...values.keys()].find((name) => name !== 'focus' && name !== 'limit');
    if (focus !== null && besideFocus !== undefined) {
      // The jump clears every filter so the entry is always found (#1327 UX §7.3).
      throw new InputError(besideFocus, `${besideFocus} cannot be combined with focus`);
    }
    const rawKind = values.get('kind');
    if (rawKind !== undefined && rawKind !== DECISION_LOG_NO_KIND && !isAskCategory(rawKind)) {
      throw new InputError(
        'kind',
        `kind must be one of ${ASK_CATEGORIES.join(', ')} or ${DECISION_LOG_NO_KIND}`,
      );
    }
    const rawQ = values.get('q');
    if (rawQ !== undefined && Array.from(rawQ).length > DECISION_LOG_QUERY_MAX) {
      throw new InputError('q', `q must be at most ${String(DECISION_LOG_QUERY_MAX)} characters`);
    }
    const q = rawQ === undefined || rawQ.trim() === '' ? null : rawQ.trim();
    const rawAfter = values.get('after');
    const after = rawAfter === undefined ? null : decisionLogCursorOf(rawAfter);
    if (rawAfter !== undefined && after === null) {
      throw new InputError('after', 'after must be the next cursor of a previous page');
    }
    const rawBefore = values.get('before');
    const before = rawBefore === undefined ? null : decisionLogCursorOf(rawBefore);
    if (rawBefore !== undefined && before === null) {
      throw new InputError('before', 'before must be the prev cursor of a previous page');
    }
    if (after !== null && before !== null) {
      throw new InputError('before', 'before cannot be combined with after');
    }
    const rawLimit = values.get('limit');
    const limit =
      rawLimit === undefined ? DECISION_LOG_PAGE_MAX : positiveOf('limit', rawLimit, DECISION_LOG_PAGE_MAX);
    return { project, epic, item, kind: rawKind ?? null, q, after, before, focus, limit };
  });
}

const isPositive = (value: unknown): value is number => isCount(value) && value > 0;

function isRef(value: unknown): value is DecisionLogRef {
  return (
    isRecord(value) &&
    isPositive(value['id']) &&
    isTimestamp(value['decidedAt']) &&
    isString(value['ownerSaid'])
  );
}

function isQuestion(value: unknown): value is DecidedQuestion {
  return (
    isRecord(value) &&
    isPositive(value['number']) &&
    isString(value['text']) &&
    Array.isArray(value['options']) &&
    value['options'].every(
      (option: unknown) => isRecord(option) && isString(option['letter']) && isString(option['text']),
    ) &&
    isString(value['recommended']) &&
    isString(value['chosen'])
  );
}

const ANSWER_COMMANDS_LOGGED: readonly unknown[] = ['approve', 'reject', 'go', 'no-go', 'done', 'override'];
const CHANNELS: readonly unknown[] = ['team console', 'hub chat', 'team chat', 'other', 'chat'];

export function isDecisionLogEntryDto(value: unknown): value is DecisionLogEntryDto {
  if (!isRecord(value)) {
    return false;
  }
  const { project, item, epic, decidedBy, categories, questions, supersededBy, supersedes } = value;
  return (
    isPositive(value['id']) &&
    isRecord(project) &&
    isString(project['slug']) &&
    isString(project['displayName']) &&
    isRecord(item) &&
    isPositive(item['number']) &&
    isNullable(item['key'], isString) &&
    isString(item['title']) &&
    isNullable(item['url'], isString) &&
    (epic === null || (isRecord(epic) && isPositive(epic['number']))) &&
    isNullable(value['kind'], isAskCategory) &&
    Array.isArray(categories) &&
    categories.every(isAskCategory) &&
    ANSWER_COMMANDS_LOGGED.includes(value['command']) &&
    (DECISION_LOG_FORMS as readonly unknown[]).includes(value['form']) &&
    isString(value['ownerSaid']) &&
    isString(value['text']) &&
    typeof value['textTruncated'] === 'boolean' &&
    (questions === null || (Array.isArray(questions) && questions.every(isQuestion))) &&
    isNullable(value['revision'], isDecisionRevision) &&
    isRecord(decidedBy) &&
    (decidedBy['kind'] === 'owner' || decidedBy['kind'] === 'approver') &&
    isString(decidedBy['login']) &&
    (DECISION_LOG_PROVENANCES as readonly unknown[]).includes(decidedBy['provenance']) &&
    isTimestamp(value['decidedAt']) &&
    (DECISION_LOG_VIA as readonly unknown[]).includes(value['via']) &&
    (value['channel'] === null || CHANNELS.includes(value['channel'])) &&
    (value['chatMessageId'] === undefined || isString(value['chatMessageId'])) &&
    typeof value['imported'] === 'boolean' &&
    isNullable(value['sourceUrl'], isString) &&
    Array.isArray(supersededBy) &&
    supersededBy.every(isRef) &&
    Array.isArray(supersedes) &&
    supersedes.every(isRef) &&
    typeof value['supersededByHidden'] === 'boolean' &&
    isNullable(value['editedAfter'], isTimestamp)
  );
}

const isCursorOrNull = (value: unknown): boolean =>
  value === null || (isString(value) && decisionLogCursorOf(value) !== null);

export function isDecisionLogListDto(value: unknown): value is DecisionLogListDto {
  return (
    isRecord(value) &&
    Array.isArray(value['decisions']) &&
    value['decisions'].every(isDecisionLogEntryDto) &&
    isCount(value['total']) &&
    isCursorOrNull(value['next']) &&
    isCursorOrNull(value['prev'])
  );
}

/**
 * `GET /api/v1/decisions/epics[?project=]` (#1445): the epic filter's choices, the distinct epics of the entries the
 * caller sees, grouped by project in slug order. `key`/`title` come from the console tracker's item, else from the
 * epic's own log entry the caller sees; both `null` when D1 holds neither (a GitHub epic nobody decided on), and the
 * console then names it by number. `truncated` when the scope holds more than `DECISION_LOG_EPICS_MAX` epics.
 */
export interface DecisionLogEpicDto {
  readonly number: number;
  readonly key: string | null;
  readonly title: string | null;
}

export interface DecisionLogEpicGroupDto {
  readonly project: string;
  readonly epics: readonly DecisionLogEpicDto[];
}

export interface DecisionLogEpicsDto {
  readonly projects: readonly DecisionLogEpicGroupDto[];
  readonly truncated: boolean;
}

export const DECISION_LOG_EPICS_MAX = 500;

function isDecisionLogEpicDto(value: unknown): value is DecisionLogEpicDto {
  return (
    isRecord(value) &&
    isCount(value['number']) &&
    value['number'] > 0 &&
    isNullable(value['key'], isString) &&
    isNullable(value['title'], isString)
  );
}

export function isDecisionLogEpicsDto(value: unknown): value is DecisionLogEpicsDto {
  return (
    isRecord(value) &&
    typeof value['truncated'] === 'boolean' &&
    Array.isArray(value['projects']) &&
    value['projects'].every(
      (group: unknown) =>
        isRecord(group) &&
        typeof group['project'] === 'string' &&
        isValidSlug(group['project']) &&
        Array.isArray(group['epics']) &&
        group['epics'].every(isDecisionLogEpicDto),
    )
  );
}

/** The longest «Заменено» reason, in code points (0068's CHECK counts the same). */
export const DECISION_LINK_REASON_MAX = 500;

/** `POST /api/v1/decisions/:id/supersede`: entry `:id` is replaced by the later entry `supersededBy`. */
export interface SupersedeDecisionInput {
  readonly supersededBy: number;
  /** Trimmed; `''` when none was given. */
  readonly reason: string;
}

/** The body of a «Заменено» mark (422 `query-invalid` with `field`): a later entry's id and an optional reason. */
export function checkSupersedeDecisionInput(body: unknown): InputCheck<SupersedeDecisionInput> {
  return checked(() => {
    if (!isRecord(body)) {
      throw new InputError('body', 'the body must be a JSON object');
    }
    const unknown = Object.keys(body).find((name) => name !== 'supersededBy' && name !== 'reason');
    if (unknown !== undefined) {
      throw new InputError(unknown, `${unknown} is not a field of this write`);
    }
    const supersededBy = body['supersededBy'];
    if (typeof supersededBy !== 'number' || !Number.isSafeInteger(supersededBy) || supersededBy < 1) {
      throw new InputError('supersededBy', 'supersededBy must be a decision id');
    }
    const reason = body['reason'] ?? '';
    if (typeof reason !== 'string' || Array.from(reason.trim()).length > DECISION_LINK_REASON_MAX) {
      throw new InputError(
        'reason',
        `reason must be text of at most ${String(DECISION_LINK_REASON_MAX)} characters`,
      );
    }
    return { supersededBy, reason: reason.trim() };
  });
}

/** A stored «Заменено» link: `decisionId` is replaced by `supersededBy`. */
export interface DecisionLogLinkDto {
  readonly id: number;
  readonly decisionId: number;
  readonly supersededBy: number;
  readonly reason: string;
  readonly linkedAt: string;
}

export function isDecisionLogLinkDto(value: unknown): value is DecisionLogLinkDto {
  return (
    isRecord(value) &&
    isPositive(value['id']) &&
    isPositive(value['decisionId']) &&
    isPositive(value['supersededBy']) &&
    isString(value['reason']) &&
    isTimestamp(value['linkedAt'])
  );
}

/**
 * Why a «Заменено» mark was refused as `decision-link-invalid` (422, `field` names `supersededBy`): the same entry, an
 * entry of another account or project, or one decided no later than the entry it would replace.
 */
export type DecisionLinkInvalidReason = 'self' | 'other-account' | 'other-project' | 'not-later';

export const DECISION_IMPORT_SKIP_REASONS = [
  'not-owner',
  'edited',
  'no-command',
  'invalid',
  'not-own-write',
  'pull-request',
  // The comment's issue no longer reads (deleted or moved): nothing to file the decision under.
  'issue-gone',
  'duplicate',
  'duplicate-revision',
] as const;

/** Why the import passed a comment by: the reason is counted, the comment never stored. */
export type DecisionImportSkipReason = (typeof DECISION_IMPORT_SKIP_REASONS)[number];

export const DECISION_IMPORT_STATES = ['queued', 'running', 'done', 'failed'] as const;
export type DecisionImportState = (typeof DECISION_IMPORT_STATES)[number];

/** Comments listed per sampled reason (`edited`, `invalid`): enough to re-answer by hand, bounded for `imports.stats`. */
export const DECISION_IMPORT_SAMPLE_MAX = 50;

/** A comment the owner may want to re-answer by hand: its issue and its id (the link is built from the repository). */
export interface DecisionImportSample {
  readonly issue: number;
  readonly commentId: number;
  /** The comment's UTC calendar day (`YYYY-MM-DD`), for the summary's «{{key}} · {{date}} ↗» link. */
  readonly day: string;
}

const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface DecisionImportStats {
  readonly pages: number;
  readonly read: number;
  readonly imported: number;
  readonly masked: number;
  readonly skipped: Readonly<Record<DecisionImportSkipReason, number>>;
  /** Up to `DECISION_IMPORT_SAMPLE_MAX` comments of each reason the owner can act on. */
  readonly samples: {
    readonly edited: readonly DecisionImportSample[];
    readonly invalid: readonly DecisionImportSample[];
  };
}

/**
 * Why a run stopped (`failed`), as a code: `stopped` (the owner's «Остановить»), `no-access` (the app cannot read the
 * repository), `owner-not-connected`, `github` (any other GitHub failure), `internal` (the console's own failure,
 * `IMPORT_FAILED_TICKS_MAX` ticks in a row, `apps/api/src/decision-log/import.ts`). A new start resumes from the cursor.
 */
export const DECISION_IMPORT_ERRORS = [
  'stopped',
  'no-access',
  'owner-not-connected',
  'github',
  'internal',
] as const;
export type DecisionImportError = (typeof DECISION_IMPORT_ERRORS)[number];

/** One project's import run (#1327 S4): `GET|POST /api/v1/projects/:slug/decisions/import`. */
export interface DecisionImportDto {
  readonly id: number;
  readonly project: string;
  /** `owner/name`, for the links of the samples. */
  readonly repo: string;
  readonly state: DecisionImportState;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
  /** GitHub limited the reads: the run waits on its own until this instant. */
  readonly notBefore: string | null;
  readonly stats: DecisionImportStats;
  readonly error: DecisionImportError | null;
}

/** `GET …/decisions/import`: the latest run, or none yet. */
export interface DecisionImportStatusDto {
  readonly import: DecisionImportDto | null;
  /** The connected owner's GitHub login: whose comments the import reads (by its numeric id); `null` unconnected. */
  readonly ownerLogin: string | null;
}

export function emptyDecisionImportStats(): DecisionImportStats {
  return {
    pages: 0,
    read: 0,
    imported: 0,
    masked: 0,
    skipped: Object.fromEntries(DECISION_IMPORT_SKIP_REASONS.map((reason) => [reason, 0])) as Record<
      DecisionImportSkipReason,
      number
    >,
    samples: { edited: [], invalid: [] },
  };
}

/** How many comments a run passed by, every reason together. */
export function decisionImportSkippedTotal(stats: DecisionImportStats): number {
  return DECISION_IMPORT_SKIP_REASONS.reduce((total, reason) => total + stats.skipped[reason], 0);
}

function isSampleList(value: unknown): value is DecisionImportSample[] {
  return (
    Array.isArray(value) &&
    value.length <= DECISION_IMPORT_SAMPLE_MAX &&
    value.every(
      (sample) =>
        isRecord(sample) &&
        isPositive(sample['issue']) &&
        isPositive(sample['commentId']) &&
        typeof sample['day'] === 'string' &&
        CALENDAR_DAY.test(sample['day']),
    )
  );
}

export function isDecisionImportStats(value: unknown): value is DecisionImportStats {
  if (!isRecord(value)) {
    return false;
  }
  const { skipped, samples } = value;
  return (
    isCount(value['pages']) &&
    isCount(value['read']) &&
    isCount(value['imported']) &&
    isCount(value['masked']) &&
    isRecord(skipped) &&
    DECISION_IMPORT_SKIP_REASONS.every((reason) => isCount(skipped[reason])) &&
    isRecord(samples) &&
    isSampleList(samples['edited']) &&
    isSampleList(samples['invalid'])
  );
}

export const isDecisionImportError = (value: unknown): value is DecisionImportError =>
  isOneOf(DECISION_IMPORT_ERRORS, value);

export function isDecisionImportDto(value: unknown): value is DecisionImportDto {
  return (
    isRecord(value) &&
    isPositive(value['id']) &&
    isString(value['project']) &&
    isValidSlug(value['project']) &&
    isString(value['repo']) &&
    isOneOf(DECISION_IMPORT_STATES, value['state']) &&
    isTimestamp(value['startedAt']) &&
    isTimestamp(value['updatedAt']) &&
    isNullable(value['finishedAt'], isTimestamp) &&
    isNullable(value['notBefore'], isTimestamp) &&
    isDecisionImportStats(value['stats']) &&
    isNullable(value['error'], isDecisionImportError)
  );
}

export function isDecisionImportStatusDto(value: unknown): value is DecisionImportStatusDto {
  return (
    isRecord(value) &&
    isNullable(value['import'], isDecisionImportDto) &&
    (value['ownerLogin'] === null || typeof value['ownerLogin'] === 'string')
  );
}
