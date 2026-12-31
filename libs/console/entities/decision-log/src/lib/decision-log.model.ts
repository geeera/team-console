import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import {
  ASK_CATEGORIES,
  DECISION_LOG_NO_EPIC,
  DECISION_LOG_NO_KIND,
  type DecidedQuestion,
  type DecisionLogEntryDto,
  type DecisionLogRef,
  type OwnerCategory,
} from '@shared/contracts';
import { UnexpectedDecisionLogResponse } from './decision-log.api';

/** What the reader narrowed the log to; every field lives in the URL (#1327 UX §5). */
export interface DecisionLogFilters {
  readonly q: string;
  readonly project: string | null;
  readonly epic: number | typeof DECISION_LOG_NO_EPIC | null;
  /** A kind, or `'none'` for entries without one (the owner's «Без вида», #1445). */
  readonly kind: OwnerCategory | typeof DECISION_LOG_NO_KIND | null;
  /** One item of `project`, reached from the task screen only. */
  readonly item: number | null;
}

export const NO_DECISION_FILTERS: DecisionLogFilters = Object.freeze({
  q: '',
  project: null,
  epic: null,
  kind: null,
  item: null,
});

/** A search runs from this many characters; one character shows nothing new (UX §5.1). */
export const DECISION_SEARCH_MIN = 2;
export const DECISION_SEARCH_DEBOUNCE_MS = 300;

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const POSITIVE = /^[1-9][0-9]{0,9}$/;

function positiveOf(raw: string | null): number | null {
  return raw !== null && POSITIVE.test(raw) ? Number(raw) : null;
}

/**
 * The filters a URL names. An unknown or malformed value is ignored (shown as «Все …»), never an error page; an epic
 * number or an item without a project is dropped, as the API would refuse it.
 */
export function decisionFiltersOf(params: { get(name: string): string | null }): DecisionLogFilters {
  const rawProject = params.get('project');
  const project = rawProject !== null && SLUG.test(rawProject) ? rawProject : null;
  const rawEpic = params.get('epic');
  const epicNumber = project === null ? null : positiveOf(rawEpic);
  const rawKind = params.get('kind');
  return {
    q: params.get('q') ?? '',
    project,
    epic: rawEpic === DECISION_LOG_NO_EPIC ? DECISION_LOG_NO_EPIC : epicNumber,
    kind:
      rawKind === DECISION_LOG_NO_KIND
        ? DECISION_LOG_NO_KIND
        : (ASK_CATEGORIES as readonly (string | null)[]).includes(rawKind)
          ? (rawKind as OwnerCategory)
          : null,
    item: project === null ? null : positiveOf(params.get('item')),
  };
}

/** The router's query params for `filters`: `null` removes a parameter. */
export function decisionQueryParamsOf(filters: DecisionLogFilters): Record<string, string | null> {
  return {
    q: filters.q === '' ? null : filters.q,
    project: filters.project,
    epic: filters.epic === null ? null : String(filters.epic),
    kind: filters.kind,
    item: filters.item === null ? null : String(filters.item),
    focus: null,
  };
}

/** The search as the API gets it: trimmed, and only from `DECISION_SEARCH_MIN` characters. */
export function searchQueryOf(q: string): string | null {
  const trimmed = q.trim();
  return Array.from(trimmed).length >= DECISION_SEARCH_MIN ? trimmed : null;
}

export function hasDecisionFilters(filters: DecisionLogFilters): boolean {
  return (
    searchQueryOf(filters.q) !== null ||
    filters.project !== null ||
    filters.epic !== null ||
    filters.kind !== null ||
    filters.item !== null
  );
}

/** `GET /api/v1/decisions`'s query for one read. */
export function decisionApiParamsOf(
  filters: DecisionLogFilters,
  page: {
    readonly after?: string | null;
    readonly before?: string | null;
    readonly focus?: number | null;
  } = {},
): Record<string, string> {
  if (page.focus !== undefined && page.focus !== null) {
    return { focus: String(page.focus) };
  }
  const params: Record<string, string> = {};
  const q = searchQueryOf(filters.q);
  if (q !== null) {
    params['q'] = q;
  }
  if (filters.project !== null) {
    params['project'] = filters.project;
  }
  if (filters.epic !== null) {
    params['epic'] = String(filters.epic);
  }
  if (filters.kind !== null) {
    params['kind'] = filters.kind;
  }
  if (filters.item !== null) {
    params['item'] = String(filters.item);
  }
  if (page.after !== undefined && page.after !== null) {
    params['after'] = page.after;
  }
  if (page.before !== undefined && page.before !== null) {
    params['before'] = page.before;
  }
  return params;
}

/**
 * Why a read did not succeed:
 * - `forbidden` — 403: no visible project, or a kind the caller may not filter on;
 * - `not-found` — 404: the project is unknown or archived, or a focused entry is hidden or gone;
 * - `invalid` — 422: the query was refused;
 * - `offline` — no answer; `session-expired` — Access wants a new login (the app root takes over);
 * - `error` — anything else, a body of the wrong shape included.
 */
export type DecisionLogFailureKind =
  'forbidden' | 'not-found' | 'invalid' | 'offline' | 'session-expired' | 'error';

export interface DecisionLogFailure {
  readonly kind: DecisionLogFailureKind;
  readonly slug: string | null;
  /** The refused query parameter of a 422 `query-invalid`, else `null`. */
  readonly field: string | null;
}

const FAILURES: HttpFailureTable<DecisionLogFailureKind> = {
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: { 403: 'forbidden', 404: 'not-found', 422: 'invalid' },
  otherwise: 'error',
};

/** Branches on the status and the problem slug only; a non-HTTP error is rethrown. */
export function decisionLogFailureOf(error: unknown): DecisionLogFailure {
  if (error instanceof UnexpectedDecisionLogResponse) {
    return { kind: 'error', slug: null, field: null };
  }
  const { kind, problem } = httpFailureOf(error, FAILURES);
  const field = problem?.extensions['field'];
  return { kind, slug: problem?.slug ?? null, field: typeof field === 'string' ? field : null };
}

/** A 422 on the search itself: over `DECISION_LOG_QUERY_MAX` characters, so the same read can never succeed. */
export function isQueryTooLong(failure: DecisionLogFailure | null): boolean {
  return failure?.kind === 'invalid' && failure.slug === 'query-invalid' && failure.field === 'q';
}

/**
 * Whose view of the log the screen draws (#1445): `owner` and `member` once the caller's accounts are read; `unknown`
 * until then (or when the read failed), when neither the owner-only nor the member-only copy is shown.
 */
export type DecisionLogViewer = 'owner' | 'member' | 'unknown';

/**
 * The filters without the one a failed read refused, or `null` when the failure is not about a filter (UX §5.2: an
 * unknown or hidden value in the URL is ignored, never an error page):
 * - 403 `account-owner-only` — a kind the caller may not filter on;
 * - 404 `project-not-found` — an unknown, archived or invisible project, with the epic number and item that need it;
 * - 422 `query-invalid` naming `project`, `epic`, `item` or `kind`.
 */
export function withoutRefusedFilter(
  filters: DecisionLogFilters,
  failure: DecisionLogFailure,
): DecisionLogFilters | null {
  const withoutProject = (): DecisionLogFilters => ({
    ...filters,
    project: null,
    epic: filters.epic === DECISION_LOG_NO_EPIC ? DECISION_LOG_NO_EPIC : null,
    item: null,
  });
  if (failure.kind === 'forbidden' && failure.slug === 'account-owner-only' && filters.kind !== null) {
    return { ...filters, kind: null };
  }
  if (failure.kind === 'not-found' && failure.slug === 'project-not-found' && filters.project !== null) {
    return withoutProject();
  }
  if (failure.kind !== 'invalid' || failure.slug !== 'query-invalid') {
    return null;
  }
  switch (failure.field) {
    case 'project':
      return filters.project === null ? null : withoutProject();
    case 'epic':
      return filters.epic === null ? null : { ...filters, epic: null };
    case 'item':
      return filters.item === null ? null : { ...filters, item: null };
    case 'kind':
      return filters.kind === null ? null : { ...filters, kind: null };
    default:
      return null;
  }
}

/** A local calendar day, `YYYY-MM-DD`, of an instant. */
export function localDayKeyOf(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(date.getFullYear())}-${month}-${day}`;
}

export interface DecisionDayGroup {
  /** Local `YYYY-MM-DD`. */
  readonly day: string;
  readonly entries: readonly DecisionLogEntryDto[];
}

/** Entries under their local day, in the order the API gives them (newest first). */
export function decisionDayGroupsOf(entries: readonly DecisionLogEntryDto[]): readonly DecisionDayGroup[] {
  const groups: { day: string; entries: DecisionLogEntryDto[] }[] = [];
  for (const entry of entries) {
    const day = localDayKeyOf(entry.decidedAt);
    const last = groups.at(-1);
    if (last?.day === day) {
      last.entries.push(entry);
    } else {
      groups.push({ day, entries: [entry] });
    }
  }
  return groups;
}

export type DayHeading =
  | { readonly kind: 'today' }
  | { readonly kind: 'yesterday' }
  | { readonly kind: 'date'; readonly withYear: boolean };

/** «Сегодня», «Вчера», a date, or a date with its year when not the current one (UX §4.1). */
export function dayHeadingOf(day: string, now: Date): DayHeading {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (day === localDayKeyOf(now)) {
    return { kind: 'today' };
  }
  if (day === localDayKeyOf(yesterday)) {
    return { kind: 'yesterday' };
  }
  return { kind: 'date', withYear: day.slice(0, 4) !== String(now.getFullYear()) };
}

/** A piece of a stored text: plain, a search hit (`<mark>`), or a stored redaction («[секрет скрыт]»). */
export interface TextSegment {
  readonly text: string;
  readonly kind: 'plain' | 'hit' | 'redacted';
}

// The kind may be empty (`[redacted:]`): the mark is still a redaction, never plain text (#1445).
const REDACTION = /\[redacted:[a-z0-9-]*\]/g;
const WORD = /[\p{L}\p{N}]+/gu;

/** The words of a search worth marking, lower-cased; one character marks nothing. */
export function searchTermsOf(q: string): readonly string[] {
  const query = searchQueryOf(q);
  if (query === null) {
    return [];
  }
  return [...new Set((query.toLocaleLowerCase().match(WORD) ?? []).filter((word) => word.length >= 2))];
}

/**
 * Where a word counts as a hit: it starts with the term less a short ending, so «хранилищем» marks «хранилища». The
 * server's stemmer decides what matches; this is only the visual mark.
 */
function stemOf(term: string): string {
  const cut = term.length > 5 ? 2 : term.length > 3 ? 1 : 0;
  return term.slice(0, term.length - cut);
}

function hitsOf(text: string, stems: readonly string[]): TextSegment[] {
  if (stems.length === 0) {
    return text === '' ? [] : [{ text, kind: 'plain' }];
  }
  const segments: TextSegment[] = [];
  let at = 0;
  for (const match of text.matchAll(WORD)) {
    const word = match[0];
    const start = match.index;
    if (!stems.some((stem) => word.toLocaleLowerCase().startsWith(stem))) {
      continue;
    }
    if (start > at) {
      segments.push({ text: text.slice(at, start), kind: 'plain' });
    }
    segments.push({ text: word, kind: 'hit' });
    at = start + word.length;
  }
  if (at < text.length) {
    segments.push({ text: text.slice(at), kind: 'plain' });
  }
  return segments;
}

/**
 * A stored text cut for display: redaction marks become their own segment (never searched, the kind never shown) and
 * search hits are marked. The text stays text: the template interpolates every segment.
 */
export function textSegmentsOf(text: string, terms: readonly string[] = []): readonly TextSegment[] {
  const stems = terms.map(stemOf);
  const segments: TextSegment[] = [];
  let at = 0;
  for (const match of text.matchAll(REDACTION)) {
    segments.push(...hitsOf(text.slice(at, match.index), stems));
    segments.push({ text: match[0], kind: 'redacted' });
    at = match.index + match[0].length;
  }
  segments.push(...hitsOf(text.slice(at), stems));
  return segments;
}

export function hasSearchHit(text: string, terms: readonly string[]): boolean {
  return textSegmentsOf(text, terms).some((segment) => segment.kind === 'hit');
}

/** The receipt words of an option-card decision (#1323), or `null` for a decision without questions. */
export interface DecisionLine {
  readonly key: string;
  readonly params: Readonly<Record<string, string | number>>;
}

export function decisionLineOf(questions: readonly DecidedQuestion[] | null): DecisionLine | null {
  if (questions === null || questions.length === 0) {
    return null;
  }
  const changed = questions.filter((question) => question.chosen !== question.recommended);
  const [first] = changed;
  if (first === undefined) {
    return { key: 'answer.decision.receipt.recommended', params: {} };
  }
  return changed.length === 1
    ? { key: 'answer.decision.receipt.changedOne', params: { n: first.number, letter: first.chosen } }
    : { key: 'answer.decision.receipt.changedMany', params: { n: changed.length } };
}

/** «в консоли» / «с телефона» / «в чате хаба» / «в чате с PM» / «на GitHub» / «импорт с GitHub» (UX §4.2 item 5). */
export function viaKeyOf(entry: Pick<DecisionLogEntryDto, 'via' | 'channel' | 'imported'>): string {
  if (entry.imported || entry.via === 'import') {
    return 'decisions.via.import';
  }
  if (entry.channel === 'hub chat' || entry.channel === 'team chat') {
    return 'decisions.via.hub';
  }
  if (entry.channel === 'chat') {
    return 'decisions.via.chat';
  }
  return `decisions.via.${entry.via}`;
}

/**
 * The command as a word: the decided receipt's words (#1323), except approve, which the log says as «Одобрено» (UX
 * §4.2) while the receipt keeps «Утверждено».
 */
export function commandKeyOf(entry: Pick<DecisionLogEntryDto, 'command'>): string {
  return entry.command === 'approve' ? 'decisions.command.approve' : `answer.receipt.status.${entry.command}`;
}

/** An entry with a «Заменено» link added on one side, as the server now stores it; any other entry unchanged. */
export function withSupersedeLink(
  entry: DecisionLogEntryDto,
  link: { readonly earlier: DecisionLogRef; readonly later: DecisionLogRef },
): DecisionLogEntryDto {
  if (entry.id === link.earlier.id && !entry.supersededBy.some((ref) => ref.id === link.later.id)) {
    return { ...entry, supersededBy: [...entry.supersededBy, link.later] };
  }
  if (entry.id === link.later.id && !entry.supersedes.some((ref) => ref.id === link.earlier.id)) {
    return { ...entry, supersedes: [...entry.supersedes, link.earlier] };
  }
  return entry;
}

/** Whether the entry is replaced, by a later entry the reader sees or by one hidden from them (TD4). */
export function isSuperseded(
  entry: Pick<DecisionLogEntryDto, 'supersededBy' | 'supersededByHidden'>,
): boolean {
  return entry.supersededBy.length > 0 || entry.supersededByHidden;
}

/** «TC-1323» on a console-tracker project, «#1323» on GitHub. */
export function itemLabelOf(entry: Pick<DecisionLogEntryDto, 'item'>): string {
  return entry.item.key ?? `#${String(entry.item.number)}`;
}

/** The owner's explanation, when it adds to the words (a head-only hub answer's sentence after the words). */
export function decisionNoteOf(entry: Pick<DecisionLogEntryDto, 'ownerSaid' | 'text'>): string | null {
  const note = entry.text.trim();
  return note === '' || note === entry.ownerSaid.trim() ? null : entry.text;
}

/** A compact question line: the chosen option and how it relates to the team's recommendation. */
export interface CompactQuestion {
  readonly number: number;
  readonly text: string;
  readonly chosenLetter: string;
  readonly chosenText: string;
  readonly asRecommended: boolean;
  readonly recommendedLetter: string;
}

export function compactQuestionsOf(questions: readonly DecidedQuestion[]): readonly CompactQuestion[] {
  return questions.map((question) => ({
    number: question.number,
    text: question.text,
    chosenLetter: question.chosen,
    chosenText: question.options.find((option) => option.letter === question.chosen)?.text ?? '',
    asRecommended: question.chosen === question.recommended,
    recommendedLetter: question.recommended,
  }));
}

/** One question with at most this many options is shown open, with no disclosure (UX §4.2 item 4). */
export const OPEN_OPTIONS_MAX = 3;

export function showsOptionsOpen(questions: readonly DecidedQuestion[]): boolean {
  return questions.length === 1 && (questions[0]?.options.length ?? 0) <= OPEN_OPTIONS_MAX;
}
