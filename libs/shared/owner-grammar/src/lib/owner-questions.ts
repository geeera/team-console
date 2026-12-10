import type { Section } from '@shared/contracts';
import { hasMixedScriptWord } from './batch';
import { pyRstrip, pyStrip } from './python-text';
import { sectionOf } from './section';

/**
 * The canonical owner-question format (#1321; #1323 builds one-tap answers on it). A team role that needs the owner
 * writes, in the issue body:
 *
 *   ## Questions for the owner            (or «## Вопросы владельцу»; `##` or `###`)
 *
 *   **Q1. Which storage do we use?**
 *   - (a) Cloudflare R2, free up to 10 GB (recommended)
 *   - (b) Self-hosted SeaweedFS
 *
 *   **Q2. …**
 *   - (a) …
 *   - (b) … (recommended)
 *
 * Questions are numbered from Q1 without gaps, options are lettered from (a) without gaps, every question has at
 * least two options and exactly one of them ends with the marker «(recommended)» / «(рекомендую)» / «(рекомендуем)».
 * The owner answers `/approve` to take every recommended option, adds one `Q2: c` line per question answered
 * differently, or `/reject why`. The section ends at the next heading of its level or higher.
 *
 * Issue text is untrusted, so the reader fails closed: a section that is there but breaks any rule is `invalid`
 * with the reason, never a guess. In particular nothing outside the one marker may speak of a recommendation, and
 * invisible or control characters void the whole section. `docs/owner-questions.md` is the reference for writers;
 * `fixtures/owner-questions.json` pins this reader for the plugin's port.
 */

export interface OwnerQuestionOption {
  /** `a`, `b`, … in order. */
  readonly letter: string;
  /** The option's markdown, the marker removed. */
  readonly text: string;
  readonly recommended: boolean;
}

export interface OwnerQuestion {
  /** 1, 2, … in order. */
  readonly number: number;
  /** The question's markdown, without its `Q<n>.` label and the bold around it. */
  readonly text: string;
  readonly options: readonly OwnerQuestionOption[];
  /** The letter of the one recommended option. */
  readonly recommended: string;
}

export type OwnerQuestionsInvalidReason =
  | 'empty'
  | 'numbering'
  | 'option-outside-question'
  | 'lettering'
  | 'too-few-options'
  | 'too-many'
  | 'recommendation'
  | 'too-long'
  | 'invisible-characters';

export type OwnerQuestionsReading =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid'; readonly reason: OwnerQuestionsInvalidReason }
  | { readonly kind: 'questions'; readonly questions: readonly OwnerQuestion[] };

/** The section headings as matched: NFKC, lower case, single spaces, no trailing colon. */
export const OWNER_QUESTIONS_HEADINGS: ReadonlySet<string> = new Set([
  'questions for the owner',
  'вопросы владельцу',
]);

export const OWNER_QUESTIONS_MAX = 20;
export const OWNER_OPTIONS_MAX = 8;
/** Longest question and option text, in code points: the record #1323 writes stays bounded. */
export const OWNER_QUESTION_MAX_LENGTH = 1000;
export const OWNER_OPTION_MAX_LENGTH = 500;
/** GitHub's body limit; a longer text is cut before any scan, so every pass stays bounded. */
const BODY_MAX_LENGTH = 65_536;
/**
 * Longest line of a section, in UTF-16 units; a longer one voids it before any per-line pattern runs. Headings are
 * only looked for on lines up to this length. Every pattern below then runs on bounded, right-stripped text (#1384
 * SECURITY: unanchored `[ \t]*…$` patterns backtrack polynomially on long space runs).
 */
const LINE_MAX_LENGTH = 2_000;
/** The longest marker with the spaces and dash before it that may still be stripped from an option. */
const MARKER_ALLOWANCE = 32;

const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
// Matched on a right-stripped line, so no trailing-space run can backtrack.
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const QUESTION = /^ {0,3}(\*\*)?Q([1-9][0-9]?)[.:)](\*\*)?[ \t]+(\S.*)$/;
const OPTION = /^[ \t]{0,4}[-*+][ \t]+\(([a-z])\)[ \t]+(\S.*)$/;
// Matched on a right-stripped option of bounded length; the spaces and dash before it are stripped by hand.
const MARKER = /\((?:recommended|рекомендую|рекомендуем)\)$/iu;
const MARKER_DASHES: ReadonlySet<string> = new Set(['—', '–', '-']);
const RECOMMEND_WORD = /recommend|рекоменд/iu;
// Format characters (zero-width, bidi), controls other than tab, and combining marks could show the owner other
// words than the reader reads; the team's questions hold none of them.
const INVISIBLE = /(?!\t)[\p{Cf}\p{M}\p{Cc}]/u;
const ANSWER_LABEL = /^(?:your answer|ваш ответ|твой ответ)[ \t]*:/iu;
const EMPHASIS = /[*_]/gu;
const LEADING_QUOTE = /^[\s>]+/u;
const SPACES = /\s+/gu;

/** `text` without the trailing characters `drop` accepts; a loop, never a backtracking pattern. */
function trimEndWhile(text: string, drop: (char: string) => boolean): string {
  let end = text.length;
  while (end > 0 && drop(text.charAt(end - 1))) {
    end -= 1;
  }
  return text.slice(0, end);
}

function headingKeyOf(text: string): string {
  return trimEndWhile(text.normalize('NFKC'), (char) => char === '#' || char === ':' || /\s/u.test(char))
    .replace(SPACES, ' ')
    .trim()
    .toLowerCase();
}

/** An option's text without its trailing marker and the spaces and dash before it, or `null` without a marker. */
function withoutMarker(text: string): string | null {
  if (!MARKER.test(text)) {
    return null;
  }
  const isSpace = (char: string): boolean => char === ' ' || char === '\t';
  const before = trimEndWhile(text.replace(MARKER, ''), isSpace);
  return trimEndWhile(MARKER_DASHES.has(before.slice(-1)) ? before.slice(0, -1) : before, isSpace);
}

function isAnswerLine(line: string): boolean {
  return ANSWER_LABEL.test(line.normalize('NFKC').replace(EMPHASIS, '').replace(LEADING_QUOTE, ''));
}

/** The section's lines (fences and HTML comments are not prose), or `null` when the body has none. */
function sectionLinesOf(body: string): string[] | null {
  const source = (body.length > BODY_MAX_LENGTH ? body.slice(0, BODY_MAX_LENGTH) : body)
    .replace(/\r\n?/g, '\n')
    .replace(COMMENT, '');
  let level: number | null = null;
  const lines: string[] = [];
  let openFence: string | null = null;
  for (const line of source.split('\n')) {
    if (openFence !== null) {
      const close = FENCE_CLOSE.exec(line)?.[1] ?? '';
      if (close !== '' && close[0] === openFence[0] && close.length >= openFence.length) {
        openFence = null;
      }
      continue;
    }
    if (FENCE.test(line)) {
      openFence = FENCE.exec(line)?.[1] ?? null;
      continue;
    }
    const heading = line.length <= LINE_MAX_LENGTH ? HEADING.exec(pyRstrip(line)) : null;
    if (heading !== null) {
      const depth = (heading[1] ?? '').length;
      if (level !== null && depth <= level) {
        return lines;
      }
      if (level === null && (depth === 2 || depth === 3)) {
        if (OWNER_QUESTIONS_HEADINGS.has(headingKeyOf(heading[2] ?? ''))) {
          level = depth;
        }
        continue;
      }
    }
    if (level !== null) {
      lines.push(line);
    }
  }
  return level === null ? null : lines;
}

/** Whether the body has a «Questions for the owner» section, valid or not: what the plugin's check looks for. */
export function hasOwnerQuestionsSection(body: string): boolean {
  return sectionLinesOf(body) !== null;
}

interface Draft {
  readonly number: number;
  text: string;
  readonly options: { readonly letter: string; text: string }[];
}

function codePoints(text: string): number {
  return Array.from(text).length;
}

function invalid(reason: OwnerQuestionsInvalidReason): OwnerQuestionsReading {
  return { kind: 'invalid', reason };
}

/** A question line's text without the bold that opened before its `Q<n>.` label. */
function questionTextOf(match: RegExpExecArray): string {
  const text = pyStrip(match[4] ?? '');
  const openedBold = match[1] !== undefined && match[3] === undefined;
  return openedBold && text.endsWith('**') ? pyStrip(text.slice(0, -2)) : text;
}

function draftsOf(lines: readonly string[]): Draft[] | OwnerQuestionsInvalidReason {
  const drafts: Draft[] = [];
  for (const line of lines) {
    if (pyStrip(line) === '' || isAnswerLine(line)) {
      continue;
    }
    const question = QUESTION.exec(line);
    if (question !== null) {
      if (Number(question[2]) !== drafts.length + 1) {
        return 'numbering';
      }
      drafts.push({ number: drafts.length + 1, text: questionTextOf(question), options: [] });
      continue;
    }
    const current = drafts.at(-1);
    const option = OPTION.exec(line);
    if (option !== null) {
      if (current === undefined) {
        return 'option-outside-question';
      }
      const letter = option[1] ?? '';
      if (letter.charCodeAt(0) !== 'a'.charCodeAt(0) + current.options.length) {
        return 'lettering';
      }
      current.options.push({ letter, text: pyStrip(option[2] ?? '') });
      continue;
    }
    // Prose before Q1 is an introduction; after it, a line continues the question or its last option.
    const last = current?.options.at(-1) ?? current;
    if (last !== undefined) {
      last.text = `${last.text} ${pyStrip(line)}`;
    }
  }
  return drafts;
}

/**
 * Text that speaks of a recommendation outside the one marker, or may: a word mixing Latin and Cyrillic letters
 * ("rеcommended" with a Cyrillic е) is a disguise the word check cannot follow (#1384 follow-up), so it voids the
 * section the same way.
 */
function isRecommendationLike(text: string): boolean {
  const normalised = text.normalize('NFKC');
  return RECOMMEND_WORD.test(normalised) || hasMixedScriptWord(normalised);
}

function questionOf(draft: Draft): OwnerQuestion | OwnerQuestionsInvalidReason {
  if (draft.options.length < 2) {
    return 'too-few-options';
  }
  if (draft.options.length > OWNER_OPTIONS_MAX) {
    return 'too-many';
  }
  if (codePoints(draft.text) > OWNER_QUESTION_MAX_LENGTH) {
    return 'too-long';
  }
  if (isRecommendationLike(draft.text)) {
    return 'recommendation';
  }
  const options: OwnerQuestionOption[] = [];
  for (const option of draft.options) {
    // The cap comes before the marker is looked for, so the pattern only ever sees bounded text.
    if (option.text.length > OWNER_OPTION_MAX_LENGTH * 2 + MARKER_ALLOWANCE) {
      return 'too-long';
    }
    const stripped = withoutMarker(option.text);
    const marked = stripped !== null;
    const text = stripped ?? option.text;
    if (codePoints(text) > OWNER_OPTION_MAX_LENGTH) {
      return 'too-long';
    }
    // Anything but the one trailing marker ("not recommended", "(recommended)" mid-line) fails closed.
    if (text === '' || isRecommendationLike(text)) {
      return 'recommendation';
    }
    options.push({ letter: option.letter, text, recommended: marked });
  }
  const recommended = options.filter((option) => option.recommended);
  if (recommended.length !== 1) {
    return 'recommendation';
  }
  return { number: draft.number, text: draft.text, options, recommended: recommended[0]?.letter ?? '' };
}

/** The owner questions of an issue body (or a comment): `none`, `invalid` with the reason, or the questions. */
export function ownerQuestionsOf(body: string): OwnerQuestionsReading {
  const lines = sectionLinesOf(body);
  if (lines === null) {
    return { kind: 'none' };
  }
  if (lines.some((line) => line.length > LINE_MAX_LENGTH)) {
    return invalid('too-long');
  }
  if (lines.some((line) => INVISIBLE.test(line))) {
    return invalid('invisible-characters');
  }
  const drafts = draftsOf(lines);
  if (typeof drafts === 'string') {
    return invalid(drafts);
  }
  if (drafts.length === 0) {
    return invalid('empty');
  }
  if (drafts.length > OWNER_QUESTIONS_MAX) {
    return invalid('too-many');
  }
  const questions: OwnerQuestion[] = [];
  for (const draft of drafts) {
    const question = questionOf(draft);
    if (typeof question === 'string') {
      return invalid(question);
    }
    questions.push(question);
  }
  return { kind: 'questions', questions };
}

/**
 * The inbox section of an item, its body taken into account (#1321): a `needs:owner` item whose team-written body
 * holds valid owner questions is a question (answered `/approve` or `/reject why`), not an action item answered
 * "done". Everything else is `sectionOf`. An outsider's body never changes the section: only the labels do.
 */
export function itemSectionOf(
  labels: readonly string[],
  kind: string | null,
  body: string,
  authorTrusted: boolean,
): Section | null {
  const section = sectionOf(labels, kind);
  return section === 'owner' && authorTrusted && ownerQuestionsOf(body).kind === 'questions'
    ? 'question'
    : section;
}
