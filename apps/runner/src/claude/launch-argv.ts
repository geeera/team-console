import { SESSION_ID } from './stream-json';

/**
 * The argv the runner launches the Claude CLI with (#639). Repository-carried config must not run code the agent did
 * not choose to run:
 * - `--strict-mcp-config` with an empty explicit `--mcp-config`: a project `.mcp.json` stdio server otherwise starts in
 *   `-p` mode with no approval (reproduced on CLI 2.1.322). The roles use no MCP server.
 * - `--setting-sources user`: only the job HOME's user settings (and the `--settings` file and managed settings) are
 *   read, so a branch the job checks out mid-run cannot bring project `env`, `enabledPlugins` or command settings in
 *   after the launch-time check. Tradeoff: a repository's own project `permissions` do not apply to the job.
 *
 * - `--disallowedTools` for the kinds that must not start a subagent (ADR 0010 decision 4): the tool is absent from the
 *   session, so "developers and reviewers are console jobs" is a launch control, not a request in the skill's text.
 *   Checked on CLI 2.1.325 (the pinned one) and 2.1.322: the `init` event lists the tool as `Task` without the flag
 *   and not at all with it; `Agent` and `Task` both name it, and both are passed so a rename either way still denies.
 *
 * Every value is its own argv element and the CLI is spawned without a shell (ADR 0009 T5), so a model id or a turn
 * limit can never become a second flag.
 */

export const EMPTY_MCP_CONFIG = '{"mcpServers":{}}';

/** The subagent tool under both names the CLI knows it by. */
export const SUBAGENT_TOOLS: readonly string[] = ['Agent', 'Task'];

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export interface LaunchArgvInput {
  readonly prompt: string;
  readonly model: string;
  readonly settingsPath: string;
  /** The role's `max_turns` from the team configuration; absent leaves the CLI's default. */
  readonly maxTurns?: number | undefined;
  /** Tools the session never gets; absent or empty leaves the CLI's set. */
  readonly disallowedTools?: readonly string[] | undefined;
  /**
   * The session to continue (#1320): its id as the stream gave it, never from the console or a file. The CLI restores
   * no flag on a resume, so every control above is passed again exactly as on the first launch.
   */
  readonly resume?: string | undefined;
}

export function claudeLaunchArgv({
  prompt,
  model,
  settingsPath,
  maxTurns,
  disallowedTools = [],
  resume,
}: LaunchArgvInput): string[] {
  if (resume !== undefined && !SESSION_ID.test(resume)) {
    throw new RangeError('resume must be a session id');
  }
  if (maxTurns !== undefined && (!Number.isSafeInteger(maxTurns) || maxTurns < 1)) {
    throw new RangeError('maxTurns must be a positive whole number');
  }
  // A bare tool name only: never a rule with arguments, never something flag-shaped.
  if (!disallowedTools.every((tool) => TOOL_NAME.test(tool))) {
    throw new RangeError('disallowedTools must be tool names');
  }
  return [
    '-p',
    prompt,
    ...(resume === undefined ? [] : ['--resume', resume]),
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    model,
    ...(maxTurns === undefined ? [] : ['--max-turns', String(maxTurns)]),
    // The flag takes a list: it sits before another flag, so it can never swallow a later value.
    ...(disallowedTools.length === 0 ? [] : ['--disallowedTools', ...disallowedTools]),
    '--settings',
    settingsPath,
    '--setting-sources',
    'user',
    '--strict-mcp-config',
    '--mcp-config',
    EMPTY_MCP_CONFIG,
  ];
}
