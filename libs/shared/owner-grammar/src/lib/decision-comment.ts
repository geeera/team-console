import {
  DECIDED_OPTION_TEXT_MAX,
  DECIDED_QUESTION_TEXT_MAX,
  DECISION_COMMENT_MAX_LENGTH,
  DECISION_LETTERS,
  DECISION_QUESTIONS_MAX,
  isDecisionRevision,
  type DecidedOption,
  type DecidedQuestion,
  type DecisionChannel,
  type DecisionChoice,
  type OwnerDecisionRecord,
} from '@shared/contracts';
import { GrammarError } from './answer-comment';
import { indexedCommandLines } from './commands';
import { pyOneLine, pyStrip } from './python-text';

/**
 * The GitHub form of an owner's decision on an option card (#1323), written by the console and read back by the
 * console (#1327) and the plugin (its Python port replays `fixtures/owner-decisions.json`):
 *
 *   /approve — owner (2026-12-10, team console): «Ответить так»
 *   Q2: b
 *
 *   - Q1. Which storage do we use? → (a)
 *     - (a) Cloudflare R2, free up to 10 GB — recommended
 *     - (b) Self-hosted SeaweedFS
 *   - Q2. Who can answer from the phone? → (b)
 *     - (a) The owner only — recommended
 *     - (b) The owner and an approver
 *
 *   <!-- pt-owner-decision {"n":2,"rev":"<64 lowercase hex>","v":1} -->
 *
 * The head line is a plain `/approve` to every reader that knows only commands; a `Qn: x` line names each question
 * answered other than recommended (the canonical grammar of `docs/owner-questions.md`); the summary carries every
 * question with all its options, so the record never needs the issue body; the marker binds it to the revision. The
 * scaffolding is fixed English, the team's texts and the owner's words are verbatim.
 */

export const DECISION_MARKER_NAME = 'pt-owner-decision';
/** What a recommended option's summary line ends with; the grammar keeps "recommend" out of every text. */
export const DECISION_RECOMMENDED_SUFFIX = ' — recommended';

const HEAD_PREFIX = '— owner (';
const CONSOLE_CHANNEL: DecisionChannel = 'team console';
const KNOWN_CHANNELS: readonly DecisionChannel[] = ['team console', 'hub chat', 'team chat'];
const PUSH_SUFFIX = ', push';
// Anchored, no nested quantifiers: linear on any line.
const HEAD = /^— owner \(([0-9]{4})-([0-9]{2})-([0-9]{2}), ([^()\n]*)\): «/u;
const CHANGED_LINE = /^Q([1-9][0-9]?): ([a-h])$/;
const CHANGED_LIKE = /^Q[0-9]/;
const QUESTION_LINE = /^- Q([1-9][0-9]?)\. (.+) → \(([a-h])\)$/u;
const QUESTION_LIKE = /^- Q/;
const OPTION_LINE = /^ {2}- \(([a-h])\) (.+)$/u;
const OPTION_LIKE = /^ {2}- /;
const MARKER_LINE = /^<!-- pt-owner-decision \{"n":([1-9][0-9]*),"rev":"([0-9a-f]{64})","v":1\} -->$/;
const MARKER_LIKE = '<!-- pt-owner-decision';
/** GitHub's comment limit; a longer body is not one the console wrote. */
const BODY_MAX_LENGTH = 65_536;
/** The longest summary line the bounds allow, with room for the scaffolding. */
const LINE_MAX_LENGTH = 2_000;

function codePoints(text: string): number {
  return Array.from(text).length;
}

function isOneLineText(text: string, max: number): boolean {
  return text !== '' && pyOneLine(text) === text && codePoints(text) <= max;
}

/** `YYYY-MM-DD` of an ISO 8601 instant, in UTC. */
function utcDateOf(instant: string): string {
  const time = Date.parse(instant);
  if (!Number.isFinite(time)) {
    throw new Error('a decision record needs decidedAt as an ISO 8601 instant');
  }
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * Why a question set is not one a decision can record, or `null`: numbered 1.. and lettered a.. without gaps, 2–8
 * options, one-line bounded texts, the recommendation and the choice among the letters. Shared by the writer (a
 * record that fails is a bug) and the reader (a summary that fails is `invalid`).
 */
function questionSetProblem(questions: readonly DecidedQuestion[]): string | null {
  if (questions.length === 0 || questions.length > DECISION_QUESTIONS_MAX) {
    return `1 to ${DECISION_QUESTIONS_MAX} questions`;
  }
  for (const [index, question] of questions.entries()) {
    if (question.number !== index + 1) {
      return 'questions numbered from 1 without gaps';
    }
    if (!isOneLineText(question.text, DECIDED_QUESTION_TEXT_MAX)) {
      return `question ${question.number}: one line of 1 to ${DECIDED_QUESTION_TEXT_MAX} characters`;
    }
    if (question.options.length < 2 || question.options.length > DECISION_LETTERS.length) {
      return `question ${question.number}: 2 to ${DECISION_LETTERS.length} options`;
    }
    for (const [position, option] of question.options.entries()) {
      if (option.letter !== DECISION_LETTERS[position]) {
        return `question ${question.number}: options lettered from a without gaps`;
      }
      if (
        !isOneLineText(option.text, DECIDED_OPTION_TEXT_MAX) ||
        option.text.endsWith(DECISION_RECOMMENDED_SUFFIX)
      ) {
        return `question ${question.number}: option texts of one line, 1 to ${DECIDED_OPTION_TEXT_MAX} characters`;
      }
    }
    const letters = question.options.map((option) => option.letter);
    if (!letters.includes(question.recommended) || !letters.includes(question.chosen)) {
      return `question ${question.number}: the recommendation and the choice are among its options`;
    }
  }
  return null;
}

/** The questions answered other than recommended, ascending: the `Qn: x` lines. */
export function changedChoicesOf(questions: readonly DecidedQuestion[]): DecisionChoice[] {
  return questions
    .filter((question) => question.chosen !== question.recommended)
    .map((question) => ({ number: question.number, letter: question.chosen }));
}

function markerOf(count: number, revision: string): string {
  // Canonical JSON: sorted keys, no spaces, nothing else.
  return `<!-- ${DECISION_MARKER_NAME} {"n":${count},"rev":"${revision}","v":1} -->`;
}

/**
 * The comment that records an owner's decision on an option card, byte for byte. Refuses empty words
 * (`needs-words`, as `answerComment`) and a record past `DECISION_COMMENT_MAX_LENGTH` (`too-long`: a record is never
 * cut). A malformed record (gaps, a choice outside the options, multi-line text) is a bug of the caller and throws.
 */
export function decisionComment(record: OwnerDecisionRecord): string {
  const words = pyOneLine(record.ownerSaid);
  if (words === '') {
    throw new GrammarError('needs-words');
  }
  if (!isDecisionRevision(record.revision)) {
    throw new Error('a decision record needs a 64 lowercase hex revision');
  }
  const problem = questionSetProblem(record.questions);
  if (problem !== null) {
    throw new Error(`a decision record needs a well-formed question set: ${problem}`);
  }
  const channel = record.via === 'push' ? `${CONSOLE_CHANNEL}${PUSH_SUFFIX}` : CONSOLE_CHANNEL;
  const lines = [`/approve ${HEAD_PREFIX}${utcDateOf(record.decidedAt)}, ${channel}): «${words}»`];
  for (const changed of changedChoicesOf(record.questions)) {
    lines.push(`Q${changed.number}: ${changed.letter}`);
  }
  lines.push('');
  for (const question of record.questions) {
    lines.push(`- Q${question.number}. ${question.text} → (${question.chosen})`);
    for (const option of question.options) {
      const mark = option.letter === question.recommended ? DECISION_RECOMMENDED_SUFFIX : '';
      lines.push(`  - (${option.letter}) ${option.text}${mark}`);
    }
  }
  lines.push('', markerOf(record.questions.length, record.revision));
  const body = `${lines.join('\n')}\n`;
  if (body.length > DECISION_COMMENT_MAX_LENGTH) {
    throw new GrammarError('too-long');
  }
  return body;
}

export type OwnerDecisionInvalidReason =
  'head' | 'changed-lines' | 'summary' | 'marker' | 'mismatch' | 'too-long';

/** What a decision head line says. `note`: whatever follows the words' closing `»` (the hub writes a sentence). */
export interface OwnerDecisionHead {
  /** `YYYY-MM-DD`, UTC. */
  readonly date: string;
  readonly channel: DecisionChannel | 'other';
  readonly via: 'web' | 'push';
  readonly ownerSaid: string;
  readonly note: string;
}

/**
 * A comment read as an owner decision. `none`: its first owner command line is not a `/approve — owner (` head (a
 * quoted one, or one behind a team note header, is no command). `head-only`: the hub's form, a head line with no
 * summary and no marker. `invalid`: a head, `Qn: x` lines, summary or marker that break a rule or disagree with each
 * other; a reader never guesses. #1327 adds `legacy` for the console's earlier `answerComment` trailer.
 */
export type OwnerDecisionReading =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid'; readonly reason: OwnerDecisionInvalidReason }
  | (OwnerDecisionHead & {
      readonly kind: 'decision';
      readonly questions: readonly DecidedQuestion[];
      /** The `Qn: x` lines, in order. */
      readonly changed: readonly DecisionChoice[];
      readonly revision: string;
    })
  | (OwnerDecisionHead & { readonly kind: 'head-only' });

function invalid(reason: OwnerDecisionInvalidReason): OwnerDecisionReading {
  return { kind: 'invalid', reason };
}

function isCalendarDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * A head line's text after its command (`— owner (date, channel): «words» note`), or `null` when it is not one: the
 * same reading for every command, so #1327's log reads the hub's `/reject — owner (…)` as it reads an approve's.
 */
export function ownerDecisionHeadOf(text: string): OwnerDecisionHead | null {
  return headOf(text);
}

/** Whether a command line's text starts like a decision head; `ownerDecisionHeadOf` judges the rest. */
export function startsLikeDecisionHead(text: string): boolean {
  return text.startsWith(HEAD_PREFIX);
}

function headOf(text: string): OwnerDecisionHead | null {
  const match = HEAD.exec(text);
  if (match === null) {
    return null;
  }
  const [prefix, year = '', month = '', day = '', rawChannel = ''] = match;
  if (!isCalendarDate(Number(year), Number(month), Number(day))) {
    return null;
  }
  const rest = text.slice(prefix.length);
  const close = rest.lastIndexOf('»');
  const ownerSaid = close < 0 ? '' : rest.slice(0, close);
  if (pyStrip(ownerSaid) === '') {
    return null;
  }
  const isPush = rawChannel.endsWith(PUSH_SUFFIX);
  const name = isPush ? rawChannel.slice(0, -PUSH_SUFFIX.length) : rawChannel;
  const known = KNOWN_CHANNELS.find((channel) => channel === name);
  return {
    date: `${year}-${month}-${day}`,
    channel: known ?? 'other',
    via: isPush ? 'push' : 'web',
    ownerSaid,
    note: pyStrip(rest.slice(close + 1)),
  };
}

function sameChoices(a: readonly DecisionChoice[], b: readonly DecisionChoice[]): boolean {
  return (
    a.length === b.length &&
    a.every((choice, index) => choice.number === b[index]?.number && choice.letter === b[index]?.letter)
  );
}

type Parsed<T> = { readonly value: T; readonly next: number } | OwnerDecisionInvalidReason;

function changedLinesOf(lines: readonly string[], start: number): Parsed<DecisionChoice[]> {
  const changed: DecisionChoice[] = [];
  let index = start;
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const match = CHANGED_LINE.exec(line);
    if (match === null) {
      if (CHANGED_LIKE.test(line)) {
        return 'changed-lines';
      }
      break;
    }
    const number = Number(match[1]);
    if (changed.length > 0 && number <= (changed.at(-1)?.number ?? 0)) {
      return 'changed-lines';
    }
    changed.push({ number, letter: match[2] ?? '' });
  }
  return { value: changed, next: index };
}

function summaryOf(lines: readonly string[], start: number): Parsed<DecidedQuestion[]> {
  const questions: DecidedQuestion[] = [];
  let index = start;
  while (index < lines.length && QUESTION_LIKE.test(lines[index] ?? '')) {
    const match = QUESTION_LINE.exec(lines[index] ?? '');
    if (match === null) {
      return 'summary';
    }
    index += 1;
    const options: DecidedOption[] = [];
    let recommended: string | null = null;
    while (index < lines.length && OPTION_LIKE.test(lines[index] ?? '')) {
      const option = OPTION_LINE.exec(lines[index] ?? '');
      if (option === null) {
        return 'summary';
      }
      const letter = option[1] ?? '';
      const text = option[2] ?? '';
      if (text.endsWith(DECISION_RECOMMENDED_SUFFIX)) {
        if (recommended !== null) {
          return 'mismatch';
        }
        recommended = letter;
        options.push({ letter, text: text.slice(0, -DECISION_RECOMMENDED_SUFFIX.length) });
      } else {
        options.push({ letter, text });
      }
      index += 1;
    }
    if (recommended === null) {
      return 'mismatch';
    }
    questions.push({
      number: Number(match[1]),
      text: match[2] ?? '',
      options,
      recommended,
      chosen: match[3] ?? '',
    });
  }
  return questionSetProblem(questions) === null ? { value: questions, next: index } : 'summary';
}

/** A decision comment's record, read back; see `OwnerDecisionReading`. */
export function ownerDecisionOf(body: string): OwnerDecisionReading {
  if (body.length > BODY_MAX_LENGTH) {
    return invalid('too-long');
  }
  const first = indexedCommandLines(body)[0];
  if (first === undefined || first.command !== 'approve' || !first.text.startsWith(HEAD_PREFIX)) {
    return { kind: 'none' };
  }
  const head = headOf(first.text);
  if (head === null) {
    return invalid('head');
  }
  // The line split `indexedCommandLines` counted with.
  const rest = body
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .slice(first.line + 1);
  const hasRecord = rest.some(
    (line) => line.includes(MARKER_LIKE) || QUESTION_LIKE.test(line) || CHANGED_LINE.test(line.trimEnd()),
  );
  if (!hasRecord) {
    return { kind: 'head-only', ...head };
  }
  if (rest.some((line) => line.length > LINE_MAX_LENGTH)) {
    return invalid('too-long');
  }
  const changed = changedLinesOf(rest, 0);
  if (typeof changed === 'string') {
    return invalid(changed);
  }
  if (rest[changed.next] !== '') {
    return invalid(QUESTION_LIKE.test(rest[changed.next] ?? '') ? 'summary' : 'changed-lines');
  }
  const summary = summaryOf(rest, changed.next + 1);
  if (typeof summary === 'string') {
    return invalid(summary);
  }
  if (summary.value.length === 0 || rest[summary.next] !== '') {
    return invalid(rest[summary.next]?.includes(MARKER_LIKE) === true ? 'marker' : 'summary');
  }
  const marker = MARKER_LINE.exec(rest[summary.next + 1] ?? '');
  if (marker === null || rest.slice(summary.next + 2).some((line) => pyStrip(line) !== '')) {
    return invalid('marker');
  }
  if (
    Number(marker[1]) !== summary.value.length ||
    !sameChoices(changed.value, changedChoicesOf(summary.value))
  ) {
    return invalid('mismatch');
  }
  return {
    kind: 'decision',
    ...head,
    questions: summary.value,
    changed: changed.value,
    revision: marker[2] ?? '',
  };
}
