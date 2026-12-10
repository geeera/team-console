import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { redactSecrets } from '@shared/redaction';
import { HANDOFF_MARKER } from './prompts';

/**
 * The state handoff between two sessions of one job (#1320 S1, architect note §2 decision 3). The ending session writes
 * it as the final message of one resumed turn; the runner redacts it and writes it to `TC_HANDOFF_FILE` in the
 * sandbox's socket directory, which the runner owns and the job may only read (`user`: group `_tcjob`, 0750). It never
 * leaves the sandbox: no event, log, heartbeat or console write carries it, and `cleanup` wipes it with the sandbox.
 */

export const HANDOFF_FILE_NAME = 'handoff.md';
/** Group-readable for the job's user on `user`; the job can neither write it nor the directory it is in. */
export const HANDOFF_FILE_MODE = 0o640;
/** A handoff is a page of state; anything longer is clipped rather than handed on whole. */
export const HANDOFF_MAX_CHARS = 64_000;
/** The fallback lists this many of the session's last tool names. */
export const FALLBACK_TOOLS = 10;

export const handoffFileOf = (socketDir: string): string => join(socketDir, HANDOFF_FILE_NAME);

const SECTION = /^## \S/m;
/** A tool name as the CLI gives it (MCP tools carry `__` and `-`); anything else is left out of the fallback. */
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

/** The last non-blank line is exactly the marker and at least one section heading came before it. */
export function isHandoffComplete(text: string): boolean {
  const lines = text.split('\n').map((line) => line.trim());
  const last = [...lines].reverse().find((line) => line !== '');
  return last === HANDOFF_MARKER && SECTION.test(text);
}

/** The session's handoff as it is written: redacted (`loose`, the log-grade mode), then clipped. */
export function sessionHandoffOf(text: string): string {
  const redacted = redactSecrets(text, 'loose');
  return redacted.length > HANDOFF_MAX_CHARS ? `${redacted.slice(0, HANDOFF_MAX_CHARS)}\n…\n` : redacted;
}

export interface FallbackFacts {
  readonly kind: string;
  readonly attempt: number;
  readonly items: readonly number[];
  readonly sessions: number;
  readonly elapsedMinutes: number;
  readonly contextTokens: number;
  readonly tools: readonly string[];
}

/**
 * What the runner itself knows when the session wrote no handoff (the turn failed, timed out or missed the marker):
 * numbers and tool names only, nothing the session wrote.
 */
export function fallbackHandoffOf(facts: FallbackFacts): string {
  const items = facts.items.filter((n) => Number.isSafeInteger(n) && n > 0).map((n) => `#${String(n)}`);
  const tools = facts.tools.filter((name) => TOOL_NAME.test(name)).slice(-FALLBACK_TOOLS);
  return [
    '## Scope and status',
    '',
    `The previous session of this ${facts.kind} job reached its context limit (${String(facts.contextTokens)} tokens) and wrote no handoff; this one was written by the runner.`,
    `Attempt ${String(facts.attempt)}; sessions so far: ${String(facts.sessions)}; minutes since the job started: ${String(facts.elapsedMinutes)}.`,
    items.length === 0 ? 'No items were named.' : `Items: ${items.join(', ')}.`,
    '',
    '## Running at handoff',
    '',
    tools.length === 0 ? 'No tool calls were seen.' : `The last tool calls: ${tools.join(', ')}.`,
    'Check the branch, open pull requests and the console for the state before you continue.',
    '',
  ].join('\n');
}

/**
 * Rewritten on every handoff, never through a symlink (only a `none` job shares the runner's user and could plant one);
 * the mode is set again because `open` applies it only to a new file.
 */
export async function writeHandoffFile(path: string, content: string): Promise<number> {
  const file = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    HANDOFF_FILE_MODE,
  );
  try {
    await file.writeFile(content, 'utf8');
    await file.chmod(HANDOFF_FILE_MODE);
  } finally {
    await file.close();
  }
  return Buffer.byteLength(content, 'utf8');
}
