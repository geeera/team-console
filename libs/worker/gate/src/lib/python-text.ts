/**
 * The few Python string semantics the plugin's gate relies on, so the port answers byte-for-byte what `pr gate`
 * answers: `str.isspace`/`strip`, `splitlines`, `\w` and `$` in a non-MULTILINE pattern, and `repr` in messages.
 */

/** Python's `str.isspace` set (JS `\s` lacks `\x1c-\x1f` and `\x85`, and adds `\ufeff`). */
export const PY_SPACE =
  '[\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';

/** Python's Unicode `\w`; JS `\w` is ASCII only. Patterns using it need the `u` flag. */
export const PY_WORD = '[\\p{L}\\p{N}_]';

/** Python's `$` without MULTILINE: the end, or just before a final newline. */
export const PY_END = '(?=\\n?$)';

const SPACE_RUN_START = new RegExp(`^${PY_SPACE}+`);
const SPACE_RUN_END = new RegExp(`${PY_SPACE}+$`);
// The file separators \x1c-\x1e are line breaks to Python's splitlines, so they belong here.
// eslint-disable-next-line no-control-regex
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

export function pyStrip(text: string): string {
  return pyRstrip(text.replace(SPACE_RUN_START, ''));
}

export function pyRstrip(text: string): string {
  return text.replace(SPACE_RUN_END, '');
}

export function pyLstrip(text: string): string {
  return text.replace(SPACE_RUN_START, '');
}

/** `str.splitlines()`: every line break Python knows, no trailing empty line. */
export function pySplitLines(text: string): string[] {
  if (text === '') {
    return [];
  }
  const lines = text.split(new RegExp(LINE_BREAK.source, 'g'));
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

/** Code points, as Python indexes and measures a `str`. */
export function codePoints(text: string): string[] {
  return Array.from(text);
}

function isPrintable(code: number): boolean {
  if (code < 0x20 || (code >= 0x7f && code <= 0xa0) || code === 0xad) {
    return false;
  }
  return !(
    (code >= 0x2000 && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202f) ||
    (code >= 0x205f && code <= 0x206f) ||
    code === 0x1680 ||
    code === 0x3000 ||
    code === 0xfeff ||
    (code >= 0xfff9 && code <= 0xfffb) ||
    (code >= 0xd800 && code <= 0xdfff)
  );
}

const NAMED_ESCAPES: Readonly<Record<string, string>> = {
  '\\': '\\\\',
  '\t': '\\t',
  '\n': '\\n',
  '\r': '\\r',
};

/** `repr(str)`: single quotes unless the text holds one and no double quote. */
export function pyRepr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const named = NAMED_ESCAPES[ch];
    if (named !== undefined) {
      out += named;
    } else if (ch === quote) {
      out += `\\${ch}`;
    } else if (isPrintable(code)) {
      out += ch;
    } else if (code < 0x100) {
      out += `\\x${code.toString(16).padStart(2, '0')}`;
    } else {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    }
  }
  return out + quote;
}

/** `repr(list_of_str)`. */
export function pyListRepr(items: readonly string[]): string {
  return `[${items.map(pyRepr).join(', ')}]`;
}
