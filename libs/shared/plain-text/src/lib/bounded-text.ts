import { looksBlank, withoutInvisibles } from './invisibles';

/** What `boundedPlainText` shows, and whether it had to cut. */
export interface BoundedText {
  readonly text: string;
  /** The text was longer than the limit; it ends with `CUT_MARK`. */
  readonly truncated: boolean;
}

/** Ends a cut text, inside the limit, so the reader sees that more was written. */
export const CUT_MARK = '…';

const ZWJ = 0x200d;
const VARIATION_SELECTOR_16 = 0xfe0f;
const FORMAT = /^\p{Cf}$/u;
const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;

const isSkinTone = (code: number): boolean => code >= 0x1f3fb && code <= 0x1f3ff;
const isControl = (code: number): boolean => code <= 0x1f || (code >= 0x7f && code <= 0x9f);
const isSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdfff;

/**
 * Code points a reader would not see, and that could make the text read as something else, removed: C0/C1 controls
 * (a tab becomes a space, CR and the Unicode line and paragraph separators a newline), every format character
 * (`Cf`: zero-width characters, bidi marks, embeddings, overrides and isolates, the BOM, tag characters) except a
 * zero-width joiner between two pictographs, which an emoji sequence needs, and lone surrogates; then what
 * `withoutInvisibles` removes besides (the Hangul fillers).
 */
function visibleCodePointsOf(text: string): string {
  const points = Array.from(text);
  const kept: string[] = [];
  // The last kept character past presentation selectors and skin tones, carried along so each ZWJ costs the same.
  let base = '';
  const keep = (point: string, code: number): void => {
    kept.push(point);
    if (code !== VARIATION_SELECTOR_16 && !isSkinTone(code)) {
      base = point;
    }
  };
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index] ?? '';
    const code = point.codePointAt(0) ?? 0;
    if (point === '\n' || point === '\r' || code === 0x2028 || code === 0x2029) {
      // CRLF is one break.
      if (!(point === '\n' && points[index - 1] === '\r')) {
        keep('\n', 0x0a);
      }
    } else if (point === '\t') {
      keep(' ', 0x20);
    } else if (code === ZWJ) {
      if (PICTOGRAPH.test(base) && PICTOGRAPH.test(points[index + 1] ?? '')) {
        keep(point, code);
      }
    } else if (!isControl(code) && !isSurrogate(code) && !FORMAT.test(point)) {
      keep(point, code);
    }
  }
  return withoutInvisibles(kept.join(''));
}

/** Trailing blanks off every line, runs of blank lines as one, no blank line at either end. */
function collapsedLines(text: string): string {
  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (line === '' && (lines.length === 0 || lines.at(-1) === '')) {
      continue;
    }
    lines.push(line);
  }
  while (lines.at(-1) === '') {
    lines.pop();
  }
  return lines.join('\n');
}

/** Whether `text` (no lone surrogates left) has more than `max` code points; stops counting once it does. */
function isLongerThan(text: string, max: number): boolean {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      index += 1;
    }
    count += 1;
    if (count > max) {
      return true;
    }
  }
  return false;
}

/** The first `max` code points of `text` without splitting a character a reader sees as one (an emoji sequence). */
function headOf(text: string, max: number): string {
  let head = '';
  let count = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    const size = Array.from(segment).length;
    if (count + size > max) {
      // One cluster longer than the whole limit (a base under thousands of marks): cut it by code points.
      return count === 0 ? Array.from(segment).slice(0, max).join('') : head;
    }
    head += segment;
    count += size;
  }
  return head;
}

/**
 * Untrusted multi-line text made safe to show as plain text, by interpolation only: invisible and reordering
 * characters removed (see `visibleCodePointsOf`), blank-line runs collapsed, and at most `maxCodePoints` code points,
 * a longer text cut on a character boundary and ending in `CUT_MARK`. `null` when nothing visible is left.
 */
export function boundedPlainText(text: string, maxCodePoints: number): BoundedText | null {
  if (!Number.isSafeInteger(maxCodePoints) || maxCodePoints < 2) {
    throw new RangeError('the limit must leave room for a character and the cut mark');
  }
  const cleaned = collapsedLines(visibleCodePointsOf(text));
  if (looksBlank(cleaned)) {
    return null;
  }
  if (isLongerThan(cleaned, maxCodePoints)) {
    return { text: `${headOf(cleaned, maxCodePoints - 1).trimEnd()}${CUT_MARK}`, truncated: true };
  }
  return { text: cleaned, truncated: false };
}

/** Untrusted text as one line: every run of whitespace is one space, then as `boundedPlainText`; `''` when nothing is left. */
export function plainLineOf(text: string, maxCodePoints: number): string {
  return boundedPlainText(text.replace(/\s+/gu, ' '), maxCodePoints)?.text ?? '';
}
