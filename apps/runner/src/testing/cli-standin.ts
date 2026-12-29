import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

/**
 * Runs one Bash tool call through the real Claude CLI with the given launch argv, and answers what the CLI did with it
 * (#1553). A stand-in Messages API on 127.0.0.1 scripts the model: its first turn asks for `Bash {command: script}`,
 * the next one ends the session. The CLI starts in a fresh directory standing in for the clone, with a fresh HOME, no
 * sign-in and a placeholder key built here, never a credential; every script under `scripts` is a stub that prints
 * `RAN <its arguments>` and its standard input, and `notes.md` is a file inside it.
 */

/** One tool call of the scripted model. */
export interface ToolCall {
  readonly name: 'Bash' | 'Read' | 'Write' | 'Edit' | 'Glob' | 'Grep';
  readonly input: Readonly<Record<string, string>>;
}

export interface ScriptedCall {
  readonly argv: readonly string[];
  readonly call: ToolCall;
  /** A call the same session makes first: the CLI edits an existing file only after a Read of it. */
  readonly after?: ToolCall;
  readonly scripts: readonly string[];
  /** The job's temp folder, handed to the CLI as `TMPDIR` and `CLAUDE_CODE_TMPDIR`; absent leaves both unset. */
  readonly tempFolder?: string;
  /**
   * An existing folder with the stub clone in `clone`, kept after the run, so a spec can put files beside the clone;
   * absent is a fresh one.
   */
  readonly root?: string;
}

export interface ScriptedBash {
  /** The launch argv with `-p` and the prompt in it, as `claudeLaunchArgv` builds it; `settingsPath` must be `SETTINGS`. */
  readonly argv: readonly string[];
  readonly script: string;
  /** Plugin scripts the stub clone holds, relative to it (`.claude/product-team/scripts/chat`), or absolute paths beside it. */
  readonly scripts: readonly string[];
}

export interface BashOutcome {
  /** The tool result's text: the stub's `RAN …` output when the CLI ran it, its refusal otherwise. */
  readonly result: string;
  readonly ran: boolean;
  /** How many stub scripts ran: two when planted text opened a second command. */
  readonly runs: number;
}

/** Whether this machine has the Claude CLI; the specs that need it are skipped where it does not. */
export function hasRealClaude(): boolean {
  try {
    execFileSync('claude', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The `--settings` path argv must name; replaced by the stub clone's own file. */
export const SETTINGS = '{settings}';

type Event = readonly [string, Record<string, unknown>];

const MESSAGE = {
  id: 'msg_standin',
  type: 'message',
  role: 'assistant',
  model: 'stand-in',
  content: [],
  stop_reason: null,
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
};

function textTurn(text: string): readonly Event[] {
  return [
    ['message_start', { message: MESSAGE }],
    ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { index: 0 }],
    ['message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }],
    ['message_stop', {}],
  ];
}

function toolTurn({ name, input }: ToolCall, id: string): readonly Event[] {
  return [
    // The CLI joins turns that share a message id, and their results with them.
    ['message_start', { message: { ...MESSAGE, id: `msg_${id}` } }],
    ['content_block_start', { index: 0, content_block: { type: 'tool_use', id, name, input: {} } }],
    [
      'content_block_delta',
      {
        index: 0,
        delta: {
          type: 'input_json_delta',
          partial_json: JSON.stringify(input),
        },
      },
    ],
    ['content_block_stop', { index: 0 }],
    ['message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } }],
    ['message_stop', {}],
  ];
}

function send(response: ServerResponse, events: readonly Event[]): void {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [type, data] of events) {
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  }
  response.end();
}

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const chunk of request) {
    text += String(chunk);
  }
  return text === '' ? null : (JSON.parse(text) as unknown);
}

interface ToolResult {
  readonly type: 'tool_result';
  readonly content: unknown;
}

function toolResultOf(body: unknown): ToolResult | null {
  if (typeof body !== 'object' || body === null || !('messages' in body) || !Array.isArray(body.messages)) {
    return null;
  }
  const last: unknown = body.messages.at(-1);
  if (typeof last !== 'object' || last === null || !('content' in last) || !Array.isArray(last.content)) {
    return null;
  }
  const found: unknown = last.content.find(
    (block: unknown) =>
      typeof block === 'object' && block !== null && 'type' in block && block.type === 'tool_result',
  );
  return (found as ToolResult | undefined) ?? null;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  return Array.isArray(content)
    ? content
        .map((part: unknown) =>
          typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : '',
        )
        .join('')
    : '';
}

/** How many tool results the conversation holds: which of the scripted calls comes next. */
function resultsIn(body: unknown): number {
  if (typeof body !== 'object' || body === null || !('messages' in body) || !Array.isArray(body.messages)) {
    return 0;
  }
  return body.messages
    .flatMap((message: unknown): unknown[] =>
      typeof message === 'object' &&
      message !== null &&
      'content' in message &&
      Array.isArray(message.content)
        ? message.content
        : [],
    )
    .filter(
      (block) =>
        typeof block === 'object' && block !== null && 'type' in block && block.type === 'tool_result',
    ).length;
}

const hasTools = (body: unknown): boolean =>
  typeof body === 'object' &&
  body !== null &&
  'tools' in body &&
  Array.isArray(body.tools) &&
  body.tools.length > 0;

export async function runScriptedBash({ argv, script, scripts }: ScriptedBash): Promise<BashOutcome> {
  return await runScriptedCall({
    argv,
    call: { name: 'Bash', input: { command: script, description: 'probe' } },
    scripts,
  });
}

/** `runScriptedBash` for any tool: `ran` tells whether a stub script ran, `result` is what the tool answered. */
export async function runScriptedCall({
  argv,
  call,
  after,
  scripts,
  tempFolder,
  root,
}: ScriptedCall): Promise<BashOutcome> {
  const calls = after === undefined ? [call] : [after, call];
  const dir = root ?? (await mkdtemp(join(tmpdir(), 'tcr-cli-')));
  const clone = join(dir, 'clone');
  const seen: { result: string | null } = { result: null };
  const server = createServer((request, response) => {
    void (async () => {
      const body = await bodyOf(request);
      if (!(request.url ?? '').startsWith('/v1/messages') || (request.url ?? '').includes('count_tokens')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"input_tokens":1}');
        return;
      }
      const toolResult = toolResultOf(body);
      if (toolResult !== null) {
        seen.result = textOf(toolResult.content);
      }
      // A side request without tools (a title, a summary) and the turn after the last tool result both just end.
      const step = resultsIn(body);
      const next = hasTools(body) ? calls[step] : undefined;
      send(response, next === undefined ? textTurn('done') : toolTurn(next, `toolu_standin${String(step)}`));
    })().catch((error: unknown) => {
      response.writeHead(500);
      response.end(error instanceof Error ? error.name : 'error');
    });
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await mkdir(join(dir, 'home'), { recursive: true });
    await mkdir(clone, { recursive: true });
    for (const path of scripts) {
      const stub = isAbsolute(path) ? path : join(clone, path);
      await mkdir(dirname(stub), { recursive: true });
      await writeFile(stub, '#!/bin/sh\necho RAN "$@"\ncat\n', { mode: 0o755 });
    }
    // A file inside the clone, for `< notes.md` and `cat notes.md |`.
    await writeFile(join(clone, 'notes.md'), 'in-clone file\n');
    const settings = join(dir, 'managed.json');
    await writeFile(settings, '{"disableAllHooks":true}');
    await new Promise<void>((resolve) => {
      const child = spawn(
        'claude',
        argv.map((arg) => (arg === SETTINGS ? settings : arg)),
        {
          cwd: clone,
          env: {
            PATH: process.env['PATH'] ?? '/usr/bin:/bin',
            HOME: join(dir, 'home'),
            ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(port)}`,
            // A placeholder the stand-in never checks; shaped like no real key.
            ANTHROPIC_API_KEY: ['stand', 'in', 'placeholder'].join('-'),
            DISABLE_AUTOUPDATER: '1',
            DISABLE_TELEMETRY: '1',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            ...(tempFolder === undefined ? {} : { TMPDIR: tempFolder, CLAUDE_CODE_TMPDIR: tempFolder }),
          },
          stdio: 'ignore',
        },
      );
      const timer = setTimeout(() => child.kill(), 60_000);
      child.on('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  } finally {
    server.close();
    if (root === undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
  if (seen.result === null) {
    throw new Error('the CLI sent no tool result back');
  }
  return {
    result: seen.result,
    ran: seen.result.startsWith('RAN '),
    runs: seen.result.match(/^RAN /gm)?.length ?? 0,
  };
}
