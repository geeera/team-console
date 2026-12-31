import { isModelId, type JobEventInput, type JobModelUsage } from '@shared/contracts';
import { rateLimitOf, type StreamRateLimit } from '../limits/rate-limit-event';

/**
 * `claude -p --output-format stream-json --verbose` read line by line into job events and the run's metrics
 * (ADR 0008 decision 9: `costUsd` and `turns` from the `result` event, for H-2 to reconcile). Text is truncated here
 * and redacted by the runner client before it leaves; tool inputs are never forwarded, only the tool's name.
 */

export const EVENT_TEXT_MAX = 2000;

export interface StreamResult {
  readonly isError: boolean;
  readonly subtype: string;
  readonly text: string;
  /** What the API answered when the CLI gave up on it; `null` when the result names no API error. */
  readonly apiError: StreamApiError | null;
  readonly costUsd: number | null;
  readonly turns: number | null;
  readonly durationMs: number | null;
  /** The result's `usage` token counts; `null` when the CLI gave none of them. */
  readonly usage: StreamUsage | null;
  /**
   * `modelUsage` (#1562): every model of the run, subagents included, which `usage` leaves out. Like `total_cost_usd` it
   * holds a resumed session's earlier spend. `null` when absent or malformed.
   */
  readonly modelUsage: readonly JobModelUsage[] | null;
  /** The session the result closes (#1320); `null` when absent or not UUID-shaped. */
  readonly sessionId: string | null;
}

/** An API error by the CLI's own fields beside the text (`billing_error`, 400), so it can be shown without the text. */
export interface StreamApiError {
  readonly code: string;
  readonly status: number | null;
}

/** Each count `null` when absent or not a non-negative whole number. */
export interface StreamUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadInputTokens: number | null;
  readonly cacheCreationInputTokens: number | null;
}

/**
 * The prompt size of one main-loop request (#1320): `input + cache_creation + cache_read` of its assistant message is
 * the context in use after it. Parallel tool calls repeat one `messageId`; per-message output tokens are placeholders
 * and are not read.
 */
export interface StreamContextUsage {
  readonly messageId: string | null;
  readonly contextTokens: number;
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
}

export const COMPACTION_TRIGGERS = ['manual', 'auto', 'unknown'] as const;
export type CompactionTrigger = (typeof COMPACTION_TRIGGERS)[number];

export interface StreamCompaction {
  readonly trigger: CompactionTrigger;
  readonly preTokens: number | null;
}

export interface StreamLine {
  readonly events: readonly JobEventInput[];
  readonly result: StreamResult | null;
  /** Text the usage-limit detector reads (assistant text, an error, the result). */
  readonly text: string;
  /** The line's `session_id` when UUID-shaped (#1320); any line may carry it. */
  readonly sessionId: string | null;
  /** A main-loop assistant message's request size; subagent messages count for nothing (their context is theirs). */
  readonly usage: StreamContextUsage | null;
  /** A main-loop tool result: the model's next request is in flight and no tool runs. */
  readonly toolResult: boolean;
  /**
   * A main-loop assistant line (#1320 S2): with `tools` empty, the model is writing and none of its tools runs, which
   * is the context watcher's boundary when the stream carries no tool-result lines.
   */
  readonly mainLoopAssistant: boolean;
  readonly compaction: StreamCompaction | null;
  /** The main-loop tool names the line asked for, for the fallback handoff. */
  readonly tools: readonly string[];
  /** A `rate_limit_event`'s usage-window numbers and enums (#1326); `null` on every other line. */
  readonly rateLimit: StreamRateLimit | null;
}

/** The shape the CLI gives session ids in; anything else is never passed back as `--resume`. */
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EMPTY = {
  events: [],
  result: null,
  text: '',
  sessionId: null,
  usage: null,
  toolResult: false,
  mainLoopAssistant: false,
  compaction: null,
  tools: [],
  rateLimit: null,
} as const satisfies StreamLine;

const truncate = (text: string): string =>
  text.length > EVENT_TEXT_MAX ? `${text.slice(0, EVENT_TEXT_MAX)}…` : text;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

const countOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

function usageOf(value: unknown): StreamUsage | null {
  if (!isRecord(value)) {
    return null;
  }
  const usage: StreamUsage = {
    inputTokens: countOrNull(value['input_tokens']),
    outputTokens: countOrNull(value['output_tokens']),
    cacheReadInputTokens: countOrNull(value['cache_read_input_tokens']),
    cacheCreationInputTokens: countOrNull(value['cache_creation_input_tokens']),
  };
  return Object.values(usage).every((count) => count === null) ? null : usage;
}

function modelUsageOf(value: unknown): readonly JobModelUsage[] | null {
  if (!isRecord(value)) {
    return null;
  }
  const entries = Object.entries(value).map(([model, usage]): JobModelUsage | null =>
    isModelId(model) && isRecord(usage)
      ? {
          model,
          usd: numberOrNull(usage['costUSD']),
          tokens: {
            input: countOrNull(usage['inputTokens']),
            output: countOrNull(usage['outputTokens']),
            cacheRead: countOrNull(usage['cacheReadInputTokens']),
            cacheWrite: countOrNull(usage['cacheCreationInputTokens']),
          },
        }
      : null,
  );
  const known = entries.filter((entry) => entry !== null);
  // One unreadable model voids the split: the rest would read as the full picture.
  return known.length === 0 || known.length < entries.length ? null : known;
}

/** A code, never words: anything else in the field is dropped, so no sentence can pass as one. */
const API_ERROR_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+){0,5}$/;
const API_ERROR_CODE_MAX = 64;

function apiErrorOf(code: unknown, status: unknown): StreamApiError | null {
  if (typeof code !== 'string' || code.length > API_ERROR_CODE_MAX || !API_ERROR_CODE.test(code)) {
    return null;
  }
  const known = typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599;
  return { code, status: known ? status : null };
}

const sessionIdOf = (value: Record<string, unknown>): string | null => {
  const id = value['session_id'];
  return typeof id === 'string' && SESSION_ID.test(id) ? id : null;
};

/** A message of the main conversation; a subagent's carries its parent tool call's id. */
const isMainLoop = (value: Record<string, unknown>): boolean =>
  value['parent_tool_use_id'] === null || value['parent_tool_use_id'] === undefined;

function contextUsageOf(message: unknown): StreamContextUsage | null {
  if (!isRecord(message) || !isRecord(message['usage'])) {
    return null;
  }
  const usage = message['usage'];
  const input = countOrNull(usage['input_tokens']);
  const creation = countOrNull(usage['cache_creation_input_tokens']);
  const read = countOrNull(usage['cache_read_input_tokens']);
  if (input === null && creation === null && read === null) {
    return null;
  }
  const id = message['id'];
  return {
    messageId: typeof id === 'string' && id.length <= 200 ? id : null,
    contextTokens: (input ?? 0) + (creation ?? 0) + (read ?? 0),
    inputTokens: input ?? 0,
    cacheCreationInputTokens: creation ?? 0,
    cacheReadInputTokens: read ?? 0,
  };
}

function compactionOf(value: Record<string, unknown>): StreamCompaction {
  const metadata = isRecord(value['compact_metadata']) ? value['compact_metadata'] : {};
  const trigger = metadata['trigger'];
  return {
    trigger: trigger === 'manual' || trigger === 'auto' ? trigger : 'unknown',
    preTokens: countOrNull(metadata['pre_tokens']),
  };
}

const log = (line: string, level: JobEventInput['level'] = 'info'): JobEventInput => ({
  level,
  kind: 'log',
  payload: { line: truncate(line) },
});

function contentOf(message: unknown): unknown[] {
  return isRecord(message) && Array.isArray(message['content']) ? message['content'] : [];
}

/** The fixed log line for a `rate_limit_event` that did not parse (#1326): its values never reach the job log. */
export const UNPARSED_RATE_LIMIT_LINE = '[rate_limit_event not parsed]';

function unparsedLineOf(line: string): StreamLine {
  if (line.includes('rate_limit_event')) {
    return { ...EMPTY, events: [log(UNPARSED_RATE_LIMIT_LINE, 'warn')] };
  }
  return { ...EMPTY, events: [log(line)], text: line };
}

/** The events without the session's own words (`payload.line`): tool names, notices and API error codes stay. */
export function withoutText(events: readonly JobEventInput[]): readonly JobEventInput[] {
  return events.filter((event) => !('line' in event.payload));
}

export function parseStreamLine(raw: string): StreamLine {
  const line = raw.trim();
  if (line === '') {
    return EMPTY;
  }
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    // Not stream-json (a warning the CLI printed): kept as a plain log line, unless it is a broken usage event.
    return unparsedLineOf(line);
  }
  if (!isRecord(value)) {
    return unparsedLineOf(line);
  }
  const sessionId = sessionIdOf(value);
  switch (value['type']) {
    case 'system':
      return {
        ...EMPTY,
        sessionId,
        events:
          value['subtype'] === 'init' ? [{ level: 'info', kind: 'notice', payload: { cli: 'init' } }] : [],
        compaction: value['subtype'] === 'compact_boundary' ? compactionOf(value) : null,
      };
    case 'assistant': {
      const events: JobEventInput[] = [];
      const apiError =
        value['is_api_error_message'] === true ? apiErrorOf(value['error'], value['api_error_status']) : null;
      if (apiError !== null) {
        events.push({
          level: 'warn',
          kind: 'notice',
          payload: { apiError: apiError.code, status: apiError.status },
        });
      }
      const texts: string[] = [];
      const tools: string[] = [];
      for (const part of contentOf(value['message'])) {
        if (isRecord(part) && part['type'] === 'text' && typeof part['text'] === 'string') {
          texts.push(part['text']);
          events.push(log(part['text']));
        } else if (isRecord(part) && part['type'] === 'tool_use' && typeof part['name'] === 'string') {
          events.push({ level: 'info', kind: 'log', payload: { tool: truncate(part['name']) } });
          tools.push(part['name']);
        }
      }
      const mainLoop = isMainLoop(value);
      return {
        ...EMPTY,
        sessionId,
        events,
        text: texts.join('\n'),
        usage: mainLoop ? contextUsageOf(value['message']) : null,
        tools: mainLoop ? tools : [],
        mainLoopAssistant: mainLoop,
      };
    }
    case 'user':
      return { ...EMPTY, sessionId, toolResult: isMainLoop(value) && isToolResult(value['message']) };
    case 'result': {
      const text = typeof value['result'] === 'string' ? value['result'] : '';
      const result: StreamResult = {
        isError: value['is_error'] === true,
        subtype: typeof value['subtype'] === 'string' ? value['subtype'] : 'unknown',
        text,
        apiError:
          value['is_error'] === true ? apiErrorOf(value['api_error_type'], value['api_error_status']) : null,
        costUsd: numberOrNull(value['total_cost_usd']),
        turns: numberOrNull(value['num_turns']),
        durationMs: numberOrNull(value['duration_ms']),
        usage: usageOf(value['usage']),
        modelUsage: modelUsageOf(value['modelUsage']),
        sessionId,
      };
      return { ...EMPTY, sessionId, result, text };
    }
    case 'rate_limit_event':
      return { ...EMPTY, sessionId, rateLimit: rateLimitOf(value) };
    default:
      return { ...EMPTY, sessionId };
  }
}

/** A `user` message that answers a tool call (rather than a prompt): its content holds a `tool_result` block. */
function isToolResult(message: unknown): boolean {
  return contentOf(message).some((part) => isRecord(part) && part['type'] === 'tool_result');
}
