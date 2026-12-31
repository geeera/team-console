import { readFileSync } from 'node:fs';
import type { ListedKindLaunch } from '../claude/prompts';

/**
 * A vendored skill's own list of commands (its first indented code block, one command a line) against the list the
 * runner allows the kind (#1567): a plugin update that changes what a job is told to run shows in the spec of its kind.
 */

const SCRIPTS = '.claude/product-team/scripts';
const ALIASES: Readonly<Record<string, string>> = {
  B: `${SCRIPTS}/backlog`,
  F: `${SCRIPTS}/files`,
  PR: `${SCRIPTS}/pr`,
};

/** The commands `skill` names, as it writes them. */
export function commandsOfSkill(skill: string): readonly string[] {
  const text = readFileSync(new URL(`../../../../.claude/skills/${skill}/SKILL.md`, import.meta.url), 'utf8');
  const block = /\n {2}```\n([\s\S]*?)\n {2}```/.exec(text)?.[1];
  if (block === undefined) {
    throw new Error(`the ${skill} skill has no list of commands`);
  }
  return block.split('\n').map((line) => line.trim());
}

/** Those of `named` that `launch` does not allow. */
export function unlistedCommands(named: readonly string[], launch: ListedKindLaunch): readonly string[] {
  return named.filter((line) => {
    const command = line.replace(/^(B|F|PR) /, (_all, name: string) => `${ALIASES[name] ?? name} `);
    return !launch.commands.some((allowed) =>
      allowed.anyArguments === true
        ? `${command} `.startsWith(`${allowed.command} `)
        : command === allowed.command,
    );
  });
}
