import type { AllowedCommand } from '../claude/launch-argv';

/**
 * The `pm-chat` skill's commands as the runner's allow-list sees them (#1553), and a model of how the CLI judges a
 * Bash command against that list. The model follows what CLI 2.1.322 and 2.1.325 do, checked against a stand-in API
 * (`cli-standin.ts`, the real-CLI spec in `launch-argv.spec.ts`), not what we would like them to do.
 */

/** One fenced example of the skill that feeds a command through a here-document, aliases written out. */
export interface HereDocExample {
  /** The whole Bash text: the command line, the body and the closing word. */
  readonly script: string;
  /** The command line without its here-document. */
  readonly command: string;
  readonly word: string;
  readonly body: string;
}

/** `CH` and `B` as the skill defines them (`` `CH` = `<path>` ``). */
export function skillAliasesOf(skill: string): ReadonlyMap<string, string> {
  return new Map(
    [...skill.matchAll(/`(CH|B)` = `([^`]+)`/g)].map(([, name = '', path = '']) => [name, path]),
  );
}

/** Every fenced here-document example of the skill (` ``` ` fences, indented ones included). */
export function hereDocExamplesOf(skill: string): readonly HereDocExample[] {
  const aliases = skillAliasesOf(skill);
  const examples: HereDocExample[] = [];
  const lines = skill.split('\n');
  let inFence = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    const start = inFence ? /^\s*(CH|B) (.+) <<'([A-Z]+)'$/.exec(line) : null;
    if (start === null) {
      continue;
    }
    const [, alias = '', rest = '', word = ''] = start;
    const end = lines.findIndex((candidate, at) => at > index && candidate.trim() === word);
    if (end === -1) {
      throw new Error(`the here-document at line ${String(index + 1)} has no closing ${word}`);
    }
    const command = `${aliases.get(alias) ?? alias} ${rest}`;
    const body = lines
      .slice(index + 1, end)
      .map((bodyLine) => bodyLine.trimStart())
      .join('\n');
    examples.push({ script: `${command} <<'${word}'\n${body}\n${word}`, command, word, body });
    index = end;
  }
  return examples;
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

/**
 * Whether the CLI, under `--permission-mode dontAsk` with `rules` as `--allowedTools`, runs `script`:
 *
 * - a pipe or a chain is split and every part is judged on its own, so an allowed command fed by `cat` of a file in
 *   the clone, or by `echo`, runs; `; env`, `&& env` and `| sh` do not;
 * - `< file` runs for a file inside the clone; a redirect to a file (`>`), `$(…)` and a backtick never do;
 * - a here-document runs under any quoted word (`<<'REPLY'`, `<<'EOF'`), never an unquoted one, and never when its body
 *   has a `{` followed by a quote before the next `}`: the CLI refuses that text (QA on PR #1600; on 2.1.322 a single
 *   quote counts too), so a JSON object cannot come through a here-document;
 * - beside that, a command runs when it equals a rule, or extends a `:*` rule by plain arguments.
 */
export function isAdmittedByCli(rules: readonly AllowedCommand[], script: string): boolean {
  const [first = '', ...rest] = script.split('\n');
  const hereDoc = /^(.*) <<(?:'([A-Za-z]+)'|([A-Za-z]+))$/.exec(first);
  if (hereDoc !== null) {
    const [, command = '', quoted, bare] = hereDoc;
    const word = quoted ?? bare ?? '';
    if (bare !== undefined || rest.at(-1) !== word) {
      return false;
    }
    const body = rest.slice(0, -1).join('\n');
    return !/\{[^}]*['"]/.test(body) && isAdmittedByCli(rules, command);
  }
  if (rest.length > 0 || /\$\(|`|>/.test(script)) {
    return false;
  }
  return script.split(/ (?:\|\||&&|;|\|) |; /).every((part) => isAllowedPart(rules, part.trim()));
}
