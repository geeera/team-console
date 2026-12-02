import { GateConfigError } from './errors';
import { globRegex } from './paths';
import { codePoints, pyLstrip, pyRepr, pyRstrip, pySplitLines, pyStrip } from './python-text';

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
