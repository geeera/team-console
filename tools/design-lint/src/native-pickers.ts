/**
 * Finds native date and time inputs (#307) and native selects (#1423) in console templates and code: their pickers
 * are the browser's and the OS's — other colours, fonts and buttons, different on iOS — so the console uses the kit's
 * `DatePicker` and `Select` instead.
 */
export interface NativePicker {
  readonly line: number;
  /** The input's `type`, or `select` for a `<select>` element. */
  readonly type: string;
  readonly snippet: string;
}

const PICKER_TYPES = 'date|time|datetime-local|month|week';

const PATTERNS: readonly RegExp[] = [
  // <input type="date"> and <input … type='time' …>
  new RegExp(`<input\\b[^>]*?\\btype\\s*=\\s*(["'])\\s*(${PICKER_TYPES})\\s*\\1`, 'gi'),
  // [type]="'date'" and [attr.type]="'date'"
  new RegExp(`\\[(?:attr\\.)?type\\]\\s*=\\s*(["'])\\s*['"\`](${PICKER_TYPES})['"\`]\\s*\\1`, 'gi'),
  // input.type = 'date' and setAttribute('type', 'date')
  new RegExp(`\\.type\\s*=\\s*(['"\`])(${PICKER_TYPES})\\1`, 'gi'),
  new RegExp(`setAttribute\\(\\s*['"\`]type['"\`]\\s*,\\s*(['"\`])(${PICKER_TYPES})\\1`, 'gi'),
];

/** A `<select>` tag in a template (the kit's own `<tc-select>` does not match). */
const SELECT_TAG = /<select\b/gi;

function lineOf(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

function snippetOf(match: string): string {
  return match.replace(/\s+/g, ' ').slice(0, 80);
}

export function findNativePickers(source: string): NativePicker[] {
  const found: NativePicker[] = [];
  for (const pattern of PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      found.push({
        line: lineOf(source, match.index),
        type: (match[2] ?? '').toLowerCase(),
        snippet: snippetOf(match[0]),
      });
    }
  }
  for (const match of source.matchAll(SELECT_TAG)) {
    found.push({ line: lineOf(source, match.index), type: 'select', snippet: snippetOf(match[0]) });
  }
  return found.sort((a, b) => a.line - b.line);
}

/** What to use instead, for the report line. */
export function kitReplacementOf(type: string): string {
  return type === 'select' ? "the kit's Select" : "the kit's DatePicker";
}
