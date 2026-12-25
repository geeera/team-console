import { randomInt } from 'node:crypto';
import type { AllowedCommand } from '../claude/launch-argv';

/**
 * The `pm-chat` skill's commands as the runner's allow-list sees them (#1553), and a model of how the CLI judges a
 * Bash command against that list. The model follows what CLI 2.1.322, 2.1.325 and 2.1.326 do, checked against a
 * stand-in API (`cli-standin.ts`, the real-CLI spec in `launch-argv.spec.ts`), not what we would like them to do.
 */

/** One fenced example of the skill that feeds a command through a here-document, aliases written out. */
export interface HereDocExample {
  /** The whole Bash text: the command line, the body and the closing marker. */
  readonly script: string;
  /** The command line without its here-document. */
  readonly command: string;
  /** The marker as the example prints it (`TC_END_XXXXXXXXXXXXXXXXXXXX`: a template the PM replaces). */
  readonly marker: string;
  readonly body: string;
}

const MARKER = /^[A-Za-z][A-Za-z0-9_]*$/;

/** `CH` and `B` as the skill defines them (`` `CH` = `<path>` ``). */
export function skillAliasesOf(skill: string): ReadonlyMap<string, string> {
  return new Map(
    [...skill.matchAll(/`(CH|B)` = `([^`]+)`/g)].map(([, name = '', path = '']) => [name, path]),
  );
}

/**
 * Every fenced here-document example of the skill (` ``` ` fences, indented ones included), the marker taken from the
 * example. Only the fence's own indentation is taken off a body line: the form's blocks are indented by two spaces.
 */
export function hereDocExamplesOf(skill: string): readonly HereDocExample[] {
  const aliases = skillAliasesOf(skill);
  const examples: HereDocExample[] = [];
  const lines = skill.split('\n');
  let fenceIndent: string | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const fence = /^(\s*)```/.exec(line);
    if (fence !== null) {
      fenceIndent = fenceIndent === null ? (fence[1] ?? '') : null;
      continue;
    }
    const start = fenceIndent === null ? null : /^\s*(CH|B) (.+) <<'([A-Za-z0-9_]+)'$/.exec(line);
    if (start === null) {
      continue;
    }
    const [, alias = '', rest = '', marker = ''] = start;
    const end = lines.findIndex((candidate, at) => at > index && candidate.trim() === marker);
    if (end === -1) {
      throw new Error(`the here-document at line ${String(index + 1)} has no closing ${marker}`);
    }
    const indent = fenceIndent ?? '';
    const command = `${aliases.get(alias) ?? alias} ${rest}`;
    const body = lines
      .slice(index + 1, end)
      .map((bodyLine) => (bodyLine.startsWith(indent) ? bodyLine.slice(indent.length) : bodyLine))
      .join('\n');
    examples.push({ script: scriptOf(command, marker, body), command, marker, body });
    index = end;
  }
  return examples;
}

export function scriptOf(command: string, marker: string, body: string): string {
  return `${command} <<'${marker}'\n${body}\n${marker}`;
}

/** The template of the skill's examples, in place of the marker the chat script printed last (plugin 0.16.0). */
export const MARKER_TEMPLATE = 'TC_END_XXXXXXXXXXXXXXXXXXXX';

/** A marker as the chat script prints one (plugin 0.16.0, `chat.new_marker`): `TC_END_` and 20 random letters and digits. */
export function freshMarker(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return 'TC_END_' + Array.from({ length: 20 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

/**
 * A marker the PM has seen before: printed by an earlier call, or one a made-up marker repeated (before 0.16.0 real
 * runs reused weak ones). Text the PM read may hold it, so it is the attack's marker.
 */
export const OLD_MARKER = 'TC_END_' + 'q7Lm2Vx9AbCdEfGhIjKl';

/**
 * The attack on a known marker (SECURITY on geeera/product-team-plugin#98): text that ends the here-document with the
 * marker and opens a second here-document of an allowed command under the same marker, so the command's own closing
 * line ends the second one and nothing is left over. Under a fresh marker the same lines stay data.
 */
export function plantedSecondCommand(planted: string, knownMarker: string): string {
  return [
    'kind: item.create',
    'authorised-by: 01J00000000000000000000MSG',
    'item-kind: feature',
    'title: T',
    'reply:',
    '  x',
    knownMarker,
    `${planted} <<'${knownMarker}'`,
    'planted text',
  ].join('\n');
}

/**
 * Read-only commands the CLI runs inside the clone without a rule: as part of a pipe they feed or take an allowed
 * command's text. Paths only inside the clone: relative, no `..`.
 */
const IN_CLONE_PATH = /^(?![/~])(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+$/;
const READ_ONLY = /^(?:cat|echo)(?: (\S+))*$/;

function isReadOnlyPart(part: string): boolean {
  if (!READ_ONLY.test(part)) {
    return false;
  }
  const [name, ...args] = part.split(' ');
  return name === 'echo' || args.every((arg) => IN_CLONE_PATH.test(arg));
}

function isAllowedPart(rules: readonly AllowedCommand[], part: string): boolean {
  // `< file` from inside the clone is admitted; from outside, refused.
  const redirect = /^(.*) < (\S+)$/.exec(part);
  if (redirect !== null) {
    return IN_CLONE_PATH.test(redirect[2] ?? '') && isAllowedPart(rules, redirect[1] ?? '');
  }
  return (
    isReadOnlyPart(part) ||
    rules.some(
      (rule) =>
        part === rule.command ||
        (rule.anyArguments === true && part.startsWith(`${rule.command} `) && !/[;|&<>$`]/.test(part)),
    )
  );
}

function isAllowedLine(rules: readonly AllowedCommand[], line: string): boolean {
  if (/\$\(|`|>/.test(line)) {
    return false;
  }
  return line.split(/ (?:\|\||&&|;|\|) |; /).every((part) => isAllowedPart(rules, part.trim()));
}

/**
 * How many commands the CLI runs for `script` under `--permission-mode dontAsk` with `rules` as `--allowedTools`, or
 * `null` when it refuses the call (it then runs none of them). Like the shell, it reads the text line by line: a line
 * with a here-document takes every following line up to the first one that is exactly its marker as the body, and
 * every other line is a command of its own, so the CLI judges each:
 *
 * - a pipe or a chain is split and every part is judged on its own, so an allowed command fed by `cat` of a file in
 *   the clone, or by `echo`, runs; `; env`, `&& env` and `| sh` do not;
 * - `< file` runs for a file inside the clone; a redirect to a file (`>`), `$(…)` and a backtick never do;
 * - a here-document runs under any quoted marker, never an unquoted one, and never when its body has a `{` followed by
 *   a quote before the next `}` (QA on PR #1600; on 2.1.322 a single quote counts too);
 * - beside that, a command runs when it equals a rule, or extends a `:*` rule by plain arguments.
 */
export function commandsRunByCli(rules: readonly AllowedCommand[], script: string): number | null {
  const lines = script.split('\n');
  let commands = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      continue;
    }
    const hereDoc = /^(.*) <<(?:'([^']+)'|(\S+))$/.exec(line);
    if (hereDoc === null) {
      if (!isAllowedLine(rules, line)) {
        return null;
      }
    } else {
      const [, command = '', quoted, bare] = hereDoc;
      const end = lines.findIndex((candidate, at) => at > index && candidate === (quoted ?? bare));
      const body = lines.slice(index + 1, end).join('\n');
      if (bare !== undefined || quoted === undefined || !MARKER.test(quoted) || end === -1) {
        return null;
      }
      if (/\{[^}]*['"]/.test(body) || !isAllowedLine(rules, command)) {
        return null;
      }
      index = end;
    }
    commands += 1;
  }
  return commands;
}

/** Whether the CLI runs `script` at all (`commandsRunByCli` is not `null`). */
export function isAdmittedByCli(rules: readonly AllowedCommand[], script: string): boolean {
  return commandsRunByCli(rules, script) !== null;
}
