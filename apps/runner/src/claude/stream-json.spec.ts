import { JOB_KINDS } from '@shared/contracts';
import { promptOf } from './prompts';
import { EVENT_TEXT_MAX, parseStreamLine, withoutText } from './stream-json';

describe('stream-json parser', () => {
  it('turns assistant text into log events and a tool call into its name only', () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Picked #569' },
          { type: 'tool_use', name: 'Bash', input: { command: 'cat ~/.ssh/id_ed25519' } },
        ],
      },
    });
    const parsed = parseStreamLine(line);
    expect(parsed.events).toEqual([
      { level: 'info', kind: 'log', payload: { line: 'Picked #569' } },
      { level: 'info', kind: 'log', payload: { tool: 'Bash' } },
    ]);
    expect(JSON.stringify(parsed.events)).not.toContain('id_ed25519');
    expect(parsed.text).toBe('Picked #569');
  });

  it('reads costUsd, turns and duration from the result event', () => {
    const parsed = parseStreamLine(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
        total_cost_usd: 0.42,
        num_turns: 9,
        duration_ms: 1200,
      }),
    );
    expect(parsed.result).toEqual({
      isError: false,
      apiError: null,
      subtype: 'success',
      text: 'ok',
      costUsd: 0.42,
      turns: 9,
      durationMs: 1200,
      usage: null,
      modelUsage: null,
      sessionId: null,
    });
  });

  it('reads the result’s modelUsage as cost and tokens per model (#1562)', () => {
    const resultWith = (modelUsage: unknown) =>
      parseStreamLine(JSON.stringify({ type: 'result', subtype: 'success', result: 'ok', modelUsage })).result
        ?.modelUsage;
    const opus = {
      inputTokens: 10,
      outputTokens: 20,
      cacheReadInputTokens: 300,
      cacheCreationInputTokens: 40,
      webSearchRequests: 0,
      costUSD: 0.4,
      contextWindow: 200_000,
    };
    expect(resultWith({ 'claude-opus-5-5': opus, 'claude-sonnet-5': { inputTokens: 5 } })).toEqual([
      {
        model: 'claude-opus-5-5',
        usd: 0.4,
        tokens: { input: 10, output: 20, cacheRead: 300, cacheWrite: 40 },
      },
      {
        model: 'claude-sonnet-5',
        usd: null,
        tokens: { input: 5, output: null, cacheRead: null, cacheWrite: null },
      },
    ]);
    expect(resultWith(undefined)).toBeNull();
    expect(resultWith({})).toBeNull();
    // Half a split would read as the full picture.
    expect(resultWith({ 'claude-opus-5-5': opus, 'claude-sonnet-5': 'broken' })).toBeNull();
    expect(resultWith({ '<script>': opus })).toBeNull();
  });

  it('reads the token counts of the result’s usage, each a non-negative whole number or null (#685)', () => {
    const resultWith = (usage: unknown) =>
      parseStreamLine(JSON.stringify({ type: 'result', subtype: 'success', result: 'ok', usage })).result
        ?.usage;
    expect(
      resultWith({
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 30,
        cache_creation_input_tokens: 40,
        server_tool_use: { web_search_requests: 1 },
      }),
    ).toEqual({ inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 40 });
    expect(
      resultWith({
        input_tokens: 10,
        output_tokens: -1,
        cache_read_input_tokens: 1.5,
        cache_creation_input_tokens: '4',
      }),
    ).toEqual({
      inputTokens: 10,
      outputTokens: null,
      cacheReadInputTokens: null,
      cacheCreationInputTokens: null,
    });
    expect(resultWith({ output_tokens: 'x' })).toBeNull();
    expect(resultWith([1, 2])).toBeNull();
  });

  it('keeps unknown numbers out of the metrics', () => {
    const parsed = parseStreamLine(
      JSON.stringify({ type: 'result', is_error: true, total_cost_usd: 'NaN', num_turns: -1 }),
    );
    expect(parsed.result).toMatchObject({ isError: true, costUsd: null, turns: null, subtype: 'unknown' });
  });

  it('keeps a non-JSON line as a log line and truncates long text', () => {
    expect(parseStreamLine('warning: something').events).toEqual([
      { level: 'info', kind: 'log', payload: { line: 'warning: something' } },
    ]);
    const long = parseStreamLine('x'.repeat(EVENT_TEXT_MAX + 50)).events[0];
    expect(String(long?.payload['line']).length).toBe(EVENT_TEXT_MAX + 1);
  });

  describe('an API error the CLI gave up on (#1555)', () => {
    /** The shape CLI 2.1.326 writes for a refused request. */
    const message = {
      type: 'assistant',
      message: { model: '<synthetic>', content: [{ type: 'text', text: 'Credit balance is too low' }] },
      error: 'billing_error',
      is_api_error_message: true,
      api_error_status: 400,
    };
    const notice = {
      level: 'warn',
      kind: 'notice',
      payload: { apiError: 'billing_error', status: 400 },
    };

    it('is told by its code and status, which stay when the text goes', () => {
      const { events, text } = parseStreamLine(JSON.stringify(message));
      expect(events).toEqual([
        notice,
        expect.objectContaining({ payload: { line: 'Credit balance is too low' } }),
      ]);
      expect(withoutText(events)).toEqual([notice]);
      expect(text).toBe('Credit balance is too low');
    });

    it.each([
      ['a sentence', 'the invoice shows 400 euro'],
      ['one word that is no code', 'Invoice'],
      ['a long value', 'a'.repeat(65)],
      ['no string', { text: 'x' }],
    ])('never takes %s for a code', (_, error) => {
      expect(withoutText(parseStreamLine(JSON.stringify({ ...message, error })).events)).toEqual([]);
    });

    it('is no error on a message that is the model’s own', () => {
      const own = { ...message, is_api_error_message: false };
      expect(withoutText(parseStreamLine(JSON.stringify(own)).events)).toEqual([]);
    });

    it('is on the result by its type and status, and only on a failed one', () => {
      const result = {
        type: 'result',
        is_error: true,
        api_error_type: 'invalid_request_error',
        api_error_status: 400,
      };
      expect(parseStreamLine(JSON.stringify(result)).result?.apiError).toEqual({
        code: 'invalid_request_error',
        status: 400,
      });
      expect(parseStreamLine(JSON.stringify({ ...result, is_error: false })).result?.apiError).toBeNull();
    });
  });

  it('maps init to a notice and ignores blank lines and other types', () => {
    expect(parseStreamLine(JSON.stringify({ type: 'system', subtype: 'init', model: 'x' })).events).toEqual([
      { level: 'info', kind: 'notice', payload: { cli: 'init' } },
    ]);
    expect(parseStreamLine('   ').events).toEqual([]);
    expect(parseStreamLine(JSON.stringify({ type: 'user', message: {} })).events).toEqual([]);
  });
});

describe('stream-json for the context watcher (#1320)', () => {
  const SESSION = '0b6f2a52-6c1e-4d0e-9a3b-2f1c8d7e6a51';
  const assistant = (extra: Record<string, unknown>, message: Record<string, unknown> = {}) =>
    parseStreamLine(
      JSON.stringify({
        type: 'assistant',
        session_id: SESSION,
        parent_tool_use_id: null,
        message: { id: 'msg_1', content: [{ type: 'tool_use', name: 'Bash', input: {} }], ...message },
        ...extra,
      }),
    );
  const usage = {
    input_tokens: 12,
    cache_creation_input_tokens: 3_000,
    cache_read_input_tokens: 40_000,
    output_tokens: 1,
  };

  it.each<[string, string, string | null]>([
    ['init', JSON.stringify({ type: 'system', subtype: 'init', session_id: SESSION }), SESSION],
    ['a result', JSON.stringify({ type: 'result', result: 'ok', session_id: SESSION }), SESSION],
    ['a user line', JSON.stringify({ type: 'user', session_id: SESSION, message: {} }), SESSION],
    [
      'an id of another shape',
      JSON.stringify({ type: 'system', subtype: 'init', session_id: '--model x' }),
      null,
    ],
    ['no id', JSON.stringify({ type: 'system', subtype: 'init' }), null],
  ])('reads the session id of %s, UUID-shaped only', (_label, line, expected) => {
    expect(parseStreamLine(line).sessionId).toBe(expected);
  });

  it('gives the result the session it closes', () => {
    expect(
      parseStreamLine(JSON.stringify({ type: 'result', result: 'ok', session_id: SESSION })).result
        ?.sessionId,
    ).toBe(SESSION);
  });

  it('reads a main-loop request size as input + cache creation + cache read, never the output placeholder', () => {
    expect(assistant({}, { usage }).usage).toEqual({
      messageId: 'msg_1',
      contextTokens: 43_012,
      inputTokens: 12,
      cacheCreationInputTokens: 3_000,
      cacheReadInputTokens: 40_000,
    });
    expect(assistant({}, { usage }).tools).toEqual(['Bash']);
  });

  it('counts a subagent’s messages for nothing: their context is their own', () => {
    const sub = assistant({ parent_tool_use_id: 'toolu_1' }, { usage });
    expect(sub.usage).toBeNull();
    expect(sub.tools).toEqual([]);
    expect(sub.events).toEqual([{ level: 'info', kind: 'log', payload: { tool: 'Bash' } }]);
  });

  it('gives parallel tool calls the one message id they share, so the watcher can count them once', () => {
    const first = assistant({}, { usage });
    const second = assistant({}, { usage, content: [{ type: 'tool_use', name: 'Read', input: {} }] });
    expect(first.usage?.messageId).toBe(second.usage?.messageId);
  });

  it.each<[string, unknown]>([
    ['no usage', undefined],
    ['usage of no counts', { output_tokens: 5 }],
    ['usage that is no object', 'big'],
  ])('reads no request size from a message with %s', (_label, value) => {
    expect(assistant({}, value === undefined ? {} : { usage: value }).usage).toBeNull();
  });

  it('marks a main-loop assistant line, never a subagent’s, a tool result or a result (#1320 S2)', () => {
    expect(assistant({}, { usage }).mainLoopAssistant).toBe(true);
    expect(
      assistant({ parent_tool_use_id: null }, { content: [{ type: 'text', text: 'hi' }] }).mainLoopAssistant,
    ).toBe(true);
    expect(assistant({ parent_tool_use_id: 'toolu_1' }, { usage }).mainLoopAssistant).toBe(false);
    expect(
      parseStreamLine(JSON.stringify({ type: 'user', session_id: SESSION, message: {} })).mainLoopAssistant,
    ).toBe(false);
    expect(parseStreamLine(JSON.stringify({ type: 'result', result: 'ok' })).mainLoopAssistant).toBe(false);
  });

  it('marks a main-loop tool result, and neither a subagent’s nor a prompt', () => {
    const toolResult = {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'x' }],
    };
    const line = (extra: Record<string, unknown>) =>
      parseStreamLine(JSON.stringify({ type: 'user', session_id: SESSION, message: toolResult, ...extra }));
    expect(line({ parent_tool_use_id: null }).toolResult).toBe(true);
    expect(line({}).toolResult).toBe(true);
    expect(line({ parent_tool_use_id: 'toolu_9' }).toolResult).toBe(false);
    expect(
      parseStreamLine(
        JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }),
      ).toolResult,
    ).toBe(false);
    // The tool's output never becomes an event.
    expect(line({}).events).toEqual([]);
  });

  it.each<[string, unknown, { trigger: string; preTokens: number | null }]>([
    ['an auto compaction', { trigger: 'auto', pre_tokens: 367_000 }, { trigger: 'auto', preTokens: 367_000 }],
    ['a manual one', { trigger: 'manual', pre_tokens: 120_000 }, { trigger: 'manual', preTokens: 120_000 }],
    ['an unknown trigger', { trigger: 'other', pre_tokens: 'x' }, { trigger: 'unknown', preTokens: null }],
    ['no metadata', undefined, { trigger: 'unknown', preTokens: null }],
  ])('reads %s from compact_boundary', (_label, metadata, expected) => {
    const parsed = parseStreamLine(
      JSON.stringify({ type: 'system', subtype: 'compact_boundary', compact_metadata: metadata }),
    );
    expect(parsed.compaction).toEqual(expected);
    expect(parsed.events).toEqual([]);
  });
});

describe('prompts', () => {
  it.each(JOB_KINDS)('has a template for %s', (kind) => {
    const prompt = promptOf({
      job: { kind, role: 'orchestrator', items: [569], projectSlug: 'team-console' },
      pluginRoot: '/r/plugin/abc',
    });
    expect(prompt).toContain('team-console');
    expect(prompt).toContain('#569');
    expect(prompt).toContain('/r/plugin/abc');
  });

  it('interpolates item numbers only', () => {
    const prompt = promptOf({
      job: {
        kind: 'slot-dev',
        role: 'orchestrator',
        items: [1, 2.5, -3, 4] as number[],
        projectSlug: 'team-console',
      },
      pluginRoot: '/p',
    });
    expect(prompt).toContain('Items: #1, #4.');
    expect(
      promptOf({ job: { kind: 'slot-pm', role: 'pm', items: [], projectSlug: 'x' }, pluginRoot: '/p' }),
    ).toContain('No items were named.');
  });

  it('puts the job-invariant lines first, so jobs on one plugin tree share the prefix (prompt_caching)', () => {
    const a = promptOf({
      job: { kind: 'review', role: 'reviewer', items: [7], projectSlug: 'a' },
      pluginRoot: '/r/plugin/t',
    });
    const b = promptOf({
      job: { kind: 'slot-pm', role: 'pm', items: [], projectSlug: 'b' },
      pluginRoot: '/r/plugin/t',
    });
    const shared = a.split('\n').slice(0, 2).join('\n');
    expect(b.startsWith(`${shared}\n`)).toBe(true);
    expect(shared).not.toMatch(/review|reviewer|#7/);
  });
});
