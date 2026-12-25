import { GateConfigError } from './errors';
import { globRegex } from './paths';
import type { GateMode } from './policy';
import { PY_SPACE, codePoints, pyLstrip, pyRepr, pyRstrip, pySplitLines, pyStrip } from './python-text';

// The plugin reads project.yml without a YAML parser (`ptlib/project.py`), on purpose: one exact reading that
// refuses what it cannot read. The port keeps that reading so the console and `pr gate` agree on every file.

/** The value without its trailing ` # comment`, and the value's top-level comma positions (code points). */
function splitOutsideQuotes(
  raw: string,
  what: string,
): { readonly value: string; readonly commas: number[] } {
  const chars = codePoints(raw);
  let quote = '';
  const commas: number[] = [];
  for (const [i, ch] of chars.entries()) {
    if (quote) {
      if (ch === quote) {
        quote = '';
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '#' && (i === 0 || chars[i - 1] === ' ' || chars[i - 1] === '\t')) {
      return { value: pyRstrip(chars.slice(0, i).join('')), commas };
    } else if (ch === ',') {
      commas.push(i);
    }
  }
  if (quote) {
    throw new GateConfigError(`${what} has an unclosed quote: ${pyRepr(pyStrip(raw))}`);
  }
  return { value: pyRstrip(raw), commas };
}

function unquote(raw: string, what: string): string {
  const item = codePoints(pyStrip(raw));
  const first = item[0];
  if (first === "'" || first === '"') {
    if (item.length < 2 || item[item.length - 1] !== first) {
      throw new GateConfigError(`${what}: cannot read ${pyRepr(item.join(''))}`);
    }
    return item.slice(1, -1).join('');
  }
  return item.join('');
}

function scalar(raw: string, what: string): string {
  const { value } = splitOutsideQuotes(raw, what);
  return pyStrip(value) ? unquote(value, what) : '';
}

/** An inline `["a", b]` list, or `- a` lines under an empty `key:`. */
function globList(inline: string, following: readonly string[], what: string): string[] {
  const value = pyStrip(splitOutsideQuotes(inline, what).value);
  if (value) {
    if (!(value.startsWith('[') && value.endsWith(']'))) {
      throw new GateConfigError(`${what} must be a list like ["apps/**", "libs/**"], got ${pyRepr(value)}`);
    }
    const body = codePoints(value).slice(1, -1);
    const { commas } = splitOutsideQuotes(body.join(''), what);
    const bounds = [-1, ...commas, body.length];
    const items = bounds.slice(1).map((end, k) => body.slice((bounds[k] ?? -1) + 1, end).join(''));
    return items
      .filter((item) => pyStrip(item) !== '')
      .map((item) => unquote(item, what))
      .filter((item) => item !== '');
  }
  const items: string[] = [];
  for (const line of following) {
    if (!pyStrip(line) || pyLstrip(line).startsWith('#')) {
      continue;
    }
    const match = /^[ \t]+-[ \t]*(.*)$/.exec(line);
    if (match?.[1] === undefined) {
      break;
    }
    items.push(scalar(match[1], what));
  }
  return items.filter((item) => item !== '');
}

/**
 * The top-level `security_paths:` globs of a project.yml given as text: paths whose change makes SECURITY required
 * on top of the built-in rules. [] when absent. Read from the PR's base branch, so a PR cannot drop its own
 * requirement. Throws when it is set but cannot be read (a second key, an empty list, an unsupported glob):
 * guessing would drop a required review.
 */
export function securityPathsFromText(text: string): string[] {
  const lines = pySplitLines(text);
  const starts = lines.flatMap((line, i) => (line.startsWith('security_paths:') ? [i] : []));
  const start = starts[0];
  if (start === undefined) {
    return [];
  }
  if (starts.length > 1) {
    throw new GateConfigError('project.yml has more than one top-level `security_paths:` key; keep one');
  }
  const inline = (lines[start] ?? '').slice('security_paths:'.length).replace(/^[ \t]*/, '');
  const paths = globList(inline, lines.slice(start + 1), 'security_paths');
  if (paths.length === 0 && splitOutsideQuotes(inline, 'security_paths').value.replaceAll(' ', '') === '[]') {
    return [];
  }
  if (paths.length === 0) {
    throw new GateConfigError(
      'security_paths is set but empty or unreadable; list globs such as ["apps/runner/templates/**"] or ' +
        'remove the key',
    );
  }
  for (const path of paths) {
    globRegex(path, 'security_paths');
  }
  return paths;
}

/** The plugin's `DEFAULT_CODE_PATHS`: what `code` means without `code_paths`. Broad on purpose. */
export const DEFAULT_CODE_PATHS: readonly string[] = Object.freeze([
  'apps/**',
  'libs/**',
  'packages/**',
  'src/**',
  'lib/**',
  'app/**',
  'server/**',
  'client/**',
  'services/**',
  'api/**',
  '*.ts',
  '*.tsx',
  '*.mts',
  '*.cts',
  '*.js',
  '*.jsx',
  '*.mjs',
  '*.cjs',
  '*.vue',
  '*.svelte*',
  '*.astro',
  '*.html',
  '*.css',
  '*.scss',
  '*.py',
  '*.go',
  '*.rs',
  '*.java',
  '*.kt',
  '*.kts',
  '*.swift',
  '*.m',
  '*.dart',
  '*.rb',
  '*.php',
  '*.cs',
  '*.c',
  '*.cc',
  '*.cpp',
  '*.h',
  '*.sql',
  '*.sh',
  '*.tf',
  'Makefile',
  '*.config.*',
  'tsconfig*.json',
]);

/** A `review:` block as `pr gate` reports it outside a console job: every key set, `configured` false without one. */
export interface ProjectReviewPolicy {
  readonly configured: boolean;
  readonly qa: GateMode;
  readonly reviewer: GateMode;
  readonly code_paths: readonly string[];
  readonly max_rework_rounds: number;
}

/** No `review:` block: QA and REVIEW on every PR. */
export function defaultReviewPolicy(): ProjectReviewPolicy {
  return {
    configured: false,
    qa: 'always',
    reviewer: 'always',
    code_paths: [...DEFAULT_CODE_PATHS],
    max_rework_rounds: 1,
  };
}

const REVIEW_KEYS: readonly string[] = ['qa', 'reviewer', 'code_paths', 'max_rework_rounds'];
const REVIEW_MODES: readonly GateMode[] = ['always', 'code', 'never'];
const REVIEW_START = /^review:[ \t]*(#.*)?$/s;
const REVIEW_LINE = /^[ \t]+([A-Za-z_]+):[ \t]*(.*)$/s;
const STARTS_WITH_SPACE = new RegExp(`^${PY_SPACE}`);

function isReviewMode(value: string): value is GateMode {
  return (REVIEW_MODES as readonly string[]).includes(value);
}

/**
 * The top-level `review:` block of a project.yml given as text (the plugin's `review_policy_from_text`): which
 * verdicts a PR needs besides SECURITY. Throws when the block is present but cannot be read unambiguously.
 */
export function reviewPolicyFromText(text: string): ProjectReviewPolicy {
  const lines = pySplitLines(text);
  const starts = lines.flatMap((line, i) => (REVIEW_START.test(line) ? [i] : []));
  const start = starts[0];
  if (start === undefined) {
    return defaultReviewPolicy();
  }
  if (starts.length > 1 || lines.some((line, i) => !starts.includes(i) && line.startsWith('review:'))) {
    throw new GateConfigError(
      'project.yml has more than one top-level `review:` key (or one with an inline value); keep a single block',
    );
  }
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (pyStrip(line) !== '' && !STARTS_WITH_SPACE.test(line) && !line.startsWith('#')) {
      break;
    }
    block.push(line);
  }
  let { qa, reviewer, code_paths: codePaths, max_rework_rounds: maxRounds } = defaultReviewPolicy();
  const seen = new Set<string>();
  for (const [i, line] of block.entries()) {
    const match = REVIEW_LINE.exec(line);
    const key = match?.[1];
    const value = match?.[2];
    if (key === undefined || value === undefined) {
      continue;
    }
    if (!REVIEW_KEYS.includes(key)) {
      throw new GateConfigError(`review.${key} is not a known setting (known: ${REVIEW_KEYS.join(', ')})`);
    }
    if (seen.has(key)) {
      throw new GateConfigError(`review.${key} is set twice`);
    }
    seen.add(key);
    if (key === 'qa' || key === 'reviewer') {
      const mode = scalar(value, `review.${key}`);
      if (!isReviewMode(mode)) {
        throw new GateConfigError(
          `review.${key} must be one of ${REVIEW_MODES.join(', ')}, not ${pyRepr(mode)}`,
        );
      }
      if (key === 'qa') {
        qa = mode;
      } else {
        reviewer = mode;
      }
    } else if (key === 'code_paths') {
      const paths = globList(value, block.slice(i + 1), 'review.code_paths');
      if (paths.length === 0) {
        throw new GateConfigError(
          'review.code_paths is set but empty or unreadable; list globs such as ["apps/**", "libs/**"]',
        );
      }
      for (const path of paths) {
        globRegex(path);
      }
      codePaths = paths;
    } else {
      const number = scalar(value, `review.${key}`);
      // ASCII digits only: Python's isdigit() also takes other scripts' digits, which this refuses (stricter).
      if (!/^[0-9]+$/.test(number)) {
        throw new GateConfigError(`review.max_rework_rounds must be a whole number, not ${pyRepr(number)}`);
      }
      maxRounds = Number(number);
    }
  }
  return { configured: true, qa, reviewer, code_paths: codePaths, max_rework_rounds: maxRounds };
}

/** Lines as Python's MULTILINE `^…$` sees them: split at `\n` only, each with its end offset. */
function multilineLines(text: string): { readonly line: string; readonly end: number }[] {
  const out: { line: string; end: number }[] = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    out.push({ line, end: offset + line.length });
    offset += line.length + 1;
  }
  return out;
}

/** Python's `str.strip(chars)`. */
function stripChars(text: string, chars: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && chars.includes(text.charAt(start))) {
    start += 1;
  }
  while (end > start && chars.includes(text.charAt(end - 1))) {
    end -= 1;
  }
  return text.slice(start, end);
}

// A user login, or a GitHub App's bot login (`<app-slug>[bot]`).
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\[bot\])?$/;
const REVIEWER_LOGINS = /^[ \t]*reviewer_logins:[ \t]*(.*)$/s;
const BLOCK_ENTRY = /^[ \t]+-[ \t]*([^#]*)/;

/**
 * `team.reviewer_logins` of a project.yml given as text (the plugin's `reviewer_logins_from_text`): `[a, b]`, `a, b`
 * or `- a` lines under an empty key; [] when absent. Throws when it is set but cannot be read, since a mangled list
 * would trust the wrong account.
 */
export function reviewerLoginsFromText(text: string): string[] {
  const found = multilineLines(text).find(({ line }) => REVIEWER_LOGINS.test(line));
  if (found === undefined) {
    return [];
  }
  const inline = pyStrip((REVIEWER_LOGINS.exec(found.line)?.[1] ?? '').split('#')[0] ?? '');
  let items: string[];
  if (inline !== '') {
    const body = inline.startsWith('[') && inline.endsWith(']') ? inline.slice(1, -1) : inline;
    items = body.split(',');
  } else {
    items = [];
    for (const line of pySplitLines(text.slice(found.end))) {
      if (pyStrip(line) === '' || pyLstrip(line).startsWith('#')) {
        continue;
      }
      const entry = BLOCK_ENTRY.exec(line);
      if (entry?.[1] === undefined) {
        break;
      }
      items.push(entry[1]);
    }
  }
  const values = items.map((item) => stripChars(pyStrip(item), '\'"')).filter((value) => value !== '');
  const unreadable = values.length === 0 && inline.replaceAll(' ', '') !== '[]';
  if (unreadable || values.some((value) => !LOGIN.test(value))) {
    throw new GateConfigError(
      "team.reviewer_logins is set but could not be read; use `[a, 'app-name[bot]']` or `- a` lines of GitHub logins",
    );
  }
  return values;
}

export type ProjectTracker = 'github' | 'console';

const TRACKER = /^tracker:[ \t]*(.*)$/s;

/**
 * `tracker:` of a project.yml given as text (the plugin's `tracker_from_text`): `github` when absent. Throws for any
 * other value or a second key: guessing `github` would let the GitHub-tracker gate judge a console project.
 */
export function trackerFromText(text: string): ProjectTracker {
  const found = multilineLines(text).flatMap(({ line }) => {
    const value = TRACKER.exec(line)?.[1];
    return value === undefined ? [] : [value];
  });
  const first = found[0];
  if (first === undefined) {
    return 'github';
  }
  if (found.length > 1) {
    throw new GateConfigError('project.yml has more than one top-level `tracker:` key; keep one');
  }
  const value = stripChars(pyStrip(splitOutsideQuotes(first, 'tracker').value), '\'"');
  if (value !== 'github' && value !== 'console') {
    throw new GateConfigError(
      `project.yml: tracker must be one of github, console, not ${pyRepr(codePoints(value).slice(0, 40).join(''))}`,
    );
  }
  return value;
}
