import { confinedToolSetOf, jobFilesRuleOf, TOOL_NAME, type ConfinedToolSet } from './launch-rules';
import { SESSION_ID } from './stream-json';

/**
 * The argv the runner launches the Claude CLI with (#639). Repository-carried config must not run code the agent did
 * not choose to run:
 * - `--strict-mcp-config` with an empty explicit `--mcp-config`: a project `.mcp.json` stdio server otherwise starts in
 *   `-p` mode with no approval (reproduced on CLI 2.1.322). The roles use no MCP server.
 * - `--setting-sources user`: only the job HOME's user settings (and the `--settings` file and managed settings) are
 *   read, so a branch the job checks out mid-run cannot bring project `env`, `enabledPlugins` or command settings in
 *   after the launch-time check. Tradeoff: a repository's own project `permissions` do not apply to the job. A kind that
 *   names its commands reads no source at all, see below.
 *
 * - `--disallowedTools` for the kinds that must not start a subagent (ADR 0010 decision 4): the tool is absent from the
 *   session, so "developers and reviewers are console jobs" is a launch control, not a request in the skill's text.
 *   Checked on CLI 2.1.325 (the pinned one) and 2.1.322: the `init` event lists the tool as `Task` without the flag
 *   and not at all with it; `Agent` and `Task` both name it, and both are passed so a rename either way still denies.
 * - A kind that names its commands (#1553) gets `--permission-mode dontAsk` with `--allowedTools`, and no setting source
 *   at all: rules of every source add up, so a rule in the operator's own user settings would widen the list. Beside
 *   those commands only the CLI's built-in read-only ones run, inside the clone. Checked on CLI 2.1.325 (the pinned one)
 *   and 2.1.322: a redirect to a file, `$(…)`, an extra flag, `env`, `curl`, Write and a read outside the clone are
 *   refused. In a pipe or a chain every part is judged on its own, so allowed and read-only commands may be combined
 *   (`cat <file in the clone> | <allowed>`, `< <file in the clone>`) and `| sh` is refused. A here-document runs under
 *   any quoted word, but not when its body has a `{` followed by a quote (PR #1600), so JSON cannot come through one. With
 *   `--setting-sources user` a user-settings rule for `env` did let it run. `--tools` leaves the session Bash and Read
 *   alone: without it SendMessage, ListAgents, CronCreate and ScheduleWakeup ran unasked under `dontAsk` on 2.1.325.
 *
 * Every value is its own argv element and the CLI is spawned without a shell (ADR 0009 T5), so a model id or a turn
 * limit can never become a second flag.
 */

export const EMPTY_MCP_CONFIG = '{"mcpServers":{}}';

/** The subagent tool under both names the CLI knows it by. */
export const SUBAGENT_TOOLS: readonly string[] = ['Agent', 'Task'];

/** The tools that reach the web (#1553): a chat turn needs none, and they are a way out for what it read. */
export const WEB_TOOLS: readonly string[] = ['WebFetch', 'WebSearch'];

/**
 * The whole tool set of a session confined to named commands (#1553). An allow-list: several of the CLI's tools ask for
 * no permission, so `dontAsk` never refuses them, and a CLI update or a signed-in account adds more.
 */
export const CONFINED_TOOLS: readonly string[] = ['Bash', 'Read'];

/** Plain words: no quote, parenthesis, comma, colon or glob that could widen a rule or end it early. */
const COMMAND = /^[A-Za-z0-9._/-]+(?: [A-Za-z0-9._/-]+)*$/;

/** One command a confined session may run: exactly as written, or with any further arguments. */
export interface AllowedCommand {
  readonly command: string;
  readonly anyArguments?: boolean;
}

export interface LaunchArgvInput {
  readonly prompt: string;
  readonly model: string;
  readonly settingsPath: string;
  /** The role's `max_turns` from the team configuration; absent leaves the CLI's default. */
  readonly maxTurns?: number | undefined;
  /** Tools the session never gets; absent or empty leaves the CLI's set. */
  readonly disallowedTools?: readonly string[] | undefined;
  /** Confines Bash to these commands; absent leaves the job user's own permission rules. */
  readonly allowedCommands?: readonly AllowedCommand[] | undefined;
  /** A confined session's whole tool set (#1567); absent is `CONFINED_TOOLS`. */
  readonly tools?: readonly string[] | undefined;
  /** Clone-relative globs the write tools may change, as `Edit(<glob>)` (#1567); needs a write tool in `tools`. */
  readonly edits?: readonly string[] | undefined;
  /** Clone-relative globs closed to the write tools (#1567): a deny rule, which wins over every `edits` glob. */
  readonly closedToEdits?: readonly string[] | undefined;
  /**
   * The job's temp folder, links resolved, for a kind that opens attached files (#1567): Read may then open what is in
   * its `tc-files`, and nothing else outside the clone.
   */
  readonly jobFilesIn?: string | undefined;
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
  allowedCommands,
  tools,
  edits,
  closedToEdits,
  jobFilesIn,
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
  if (allowedCommands?.every(({ command }) => COMMAND.test(command)) === false) {
    throw new RangeError('allowedCommands must be plain words');
  }
  if (allowedCommands === undefined && (tools ?? edits ?? closedToEdits ?? jobFilesIn) !== undefined) {
    throw new RangeError('tools, edits and attached files confine a session that names its commands');
  }
  const toolSet =
    allowedCommands === undefined
      ? null
      : confinedToolSetOf(tools ?? CONFINED_TOOLS, edits ?? [], disallowedTools, closedToEdits);
  if (jobFilesIn !== undefined && !(tools ?? CONFINED_TOOLS).includes('Read')) {
    throw new RangeError('attached files are opened with Read');
  }
  const readRules = jobFilesIn === undefined ? [] : [jobFilesRuleOf(jobFilesIn)];
  const denied = [...disallowedTools, ...(toolSet?.closedRules ?? [])];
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
    ...(denied.length === 0 ? [] : ['--disallowedTools', ...denied]),
    ...(allowedCommands === undefined || toolSet === null
      ? []
      : confinedArgv(toolSet, readRules, allowedCommands)),
    '--settings',
    settingsPath,
    '--setting-sources',
    allowedCommands === undefined ? 'user' : '',
    '--strict-mcp-config',
    '--mcp-config',
    EMPTY_MCP_CONFIG,
  ];
}

/** `--tools`, `dontAsk` and the rules of a session confined to named commands (#1553), its path rules first (#1567). */
function confinedArgv(
  { tools, editRules }: ConfinedToolSet,
  readRules: readonly string[],
  allowedCommands: readonly AllowedCommand[],
): string[] {
  const rules = [
    ...editRules,
    ...readRules,
    ...allowedCommands.map(
      ({ command, anyArguments }) => `Bash(${command}${anyArguments === true ? ':*' : ''})`,
    ),
  ];
  // An empty list still confines: the flag needs a value, so it is left out and `dontAsk` refuses everything.
  return [
    '--tools',
    tools,
    '--permission-mode',
    'dontAsk',
    ...(rules.length === 0 ? [] : ['--allowedTools', ...rules]),
  ];
}
