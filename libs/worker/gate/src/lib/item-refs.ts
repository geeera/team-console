import { PY_END, PY_SPACE as S, PY_WORD as W, pyStrip } from './python-text';

// The items a PR names (ADR 0006 decision 2): a key (`TC-412`) or a bare number, as the head branch's first
// segment after its type (`feature/tc-412-slug`) or after a closing keyword in the title or body, where a bare
// number is prose. Python's `\b` is Unicode-aware, so the boundaries here are explicit lookarounds over Python's `\w`.
const REF = '(?:[A-Za-z]{2,5}-|#)?[1-9][0-9]{0,8}';
// In the title or body a reference carries its `#` or key prefix, as GitHub reads `Closes #412`: `fixes 2 bugs`
// names nothing. HTML comments are deliberately not stripped: hidden text only asks for more link records, and
// stripping would let an unbalanced `<!--` in visible text hide a real reference.
const TEXT_REF = '(?:[A-Za-z]{2,5}-|#)[1-9][0-9]{0,8}';
const BEFORE_NON_WORD = `(?!${W})`;
const BRANCH_REF = new RegExp(`^[a-z]+/(${REF})(?:[-_/.]|${PY_END})`, 'iu');
const KEYWORD = new RegExp(`(?<!${W})(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)${S}*:?${S}+`, 'giu');
// A ref always ends on a digit, so `\b` after it is "no word character follows".
const FIRST_REF = new RegExp(`(${TEXT_REF})${BEFORE_NON_WORD}`, 'yu');
// Every key of a list after one keyword: `TC-1, TC-2`, `TC-1 TC-2`, `TC-1 and TC-2`, `TC-1 & TC-2`.
const NEXT_REF = new RegExp(
  `(?:${S}*(?:,|&|(?<!${W})and${BEFORE_NON_WORD})${S}*|${S}+)(${TEXT_REF})${BEFORE_NON_WORD}`,
  'iyu',
);
// Markdown a reader does not see as part of a key, and the other hyphens a key may be typed with.
const MARKUP = /[*_`~[\]()<>"']/g;
const HYPHENS = /[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g;
const WHOLE_REF = new RegExp(`^(?:${REF})$`);

/** `TC-412` (upper-cased) or `412` for a reference the console can address, else null. */
export function itemRef(raw: string): string | null {
  const ref = pyStrip(raw).replace(/^#+/, '');
  return WHOLE_REF.test(ref) ? ref.toUpperCase() : null;
}

function closingRefs(text: string): string[] {
  const refs: string[] = [];
  const plain = text.replace(HYPHENS, '-').replace(MARKUP, ' ');
  for (const keyword of plain.matchAll(KEYWORD)) {
    let position = keyword.index + keyword[0].length;
    let pattern = FIRST_REF;
    for (;;) {
      pattern.lastIndex = position;
      const match = pattern.exec(plain);
      if (match?.[1] === undefined) {
        break;
      }
      refs.push(match[1]);
      position = pattern.lastIndex;
      pattern = NEXT_REF;
    }
  }
  return refs;
}

/** The item references of a PR, the head branch's first, each once. */
export function itemRefs(headRef: string, title = '', body = '', branchOnly = false): string[] {
  const found: string[] = [];
  const branch = BRANCH_REF.exec(headRef.replace(HYPHENS, '-'));
  if (branch?.[1] !== undefined) {
    found.push(branch[1]);
  }
  if (!branchOnly) {
    for (const text of [title, body]) {
      found.push(...closingRefs(text));
    }
  }
  const refs: string[] = [];
  for (const raw of found) {
    const ref = itemRef(raw);
    if (ref && !refs.includes(ref)) {
      refs.push(ref);
    }
  }
  return refs;
}

/**
 * Whether item `key` (`TC-412`) is among the references a PR names: that key, or its bare number. Only that way
 * round (#628): a PR naming `ST-412` does not name item 412 of this project.
 */
export function namesItem(refs: readonly string[], key: string): boolean {
  const number = key.slice(key.lastIndexOf('-') + 1);
  return refs.some((ref) => ref === key || ref === number);
}
