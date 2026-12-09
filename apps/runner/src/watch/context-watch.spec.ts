import { MODEL_ALLOW_LIST } from '@shared/contracts';
import type { StreamContextUsage, StreamLine } from '../claude/stream-json';
import {
  contextLimitOf,
  contextStateOf,
  initialContextState,
  knownContextWindowOf,
  type ContextState,
} from './context-watch';

const HAIKU = MODEL_ALLOW_LIST.find((model) => model.startsWith('claude-haiku-4-'));

const usage = (
  contextTokens: number,
  messageId: string | null = `msg_${String(contextTokens)}`,
): Pick<StreamLine, 'usage' | 'compaction'> => {
  const value: StreamContextUsage = {
    messageId,
    contextTokens,
    inputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: contextTokens,
  };
  return { usage: value, compaction: null };
};
const compaction: Pick<StreamLine, 'usage' | 'compaction'> = {
  usage: null,
  compaction: { trigger: 'auto', preTokens: 290_000 },
};

const run = (lines: readonly Pick<StreamLine, 'usage' | 'compaction'>[], limit = 100_000): ContextState[] => {
  const states: ContextState[] = [];
  let state = initialContextState(limit);
  for (const line of lines) {
    state = contextStateOf(state, line);
    states.push(state);
  }
  return states;
};

describe('contextLimitOf (#1320, decision 4)', () => {
  it.each<[string, string, number, number]>([
    ['a 1M model keeps the configured 300k', 'claude-opus-5-5', 300_000, 300_000],
    ['Sonnet 5 keeps it too', 'claude-sonnet-5', 300_000, 300_000],
    ['Fable keeps it too', 'claude-fable-5-1', 300_000, 300_000],
    ['a 1M model caps a configured 2M at 750k', 'claude-opus-5-5', 2_000_000, 750_000],
    ['the 200K model caps 300k at 150k', HAIKU ?? '', 300_000, 150_000],
    ['the 200K model keeps a configured 60k', HAIKU ?? '', 60_000, 60_000],
    ['an unknown model keeps the configured value', 'claude-next-9', 300_000, 300_000],
  ])('%s', (_label, model, configured, expected) => {
    expect(contextLimitOf(model, configured)).toBe(expected);
  });

  it('knows a window for every pinned model and none for any other id', () => {
    expect(HAIKU).toBeDefined();
    for (const model of MODEL_ALLOW_LIST) {
      expect(knownContextWindowOf(model)).toBeGreaterThanOrEqual(200_000);
    }
    expect(knownContextWindowOf('opus')).toBeNull();
  });
});

describe('contextStateOf', () => {
  it('reads the newest request size and goes near-limit at 80 % and over-limit at the limit', () => {
    expect(
      run([usage(10_000), usage(80_000), usage(99_999), usage(100_000)]).map((s) => [s.tokens, s.level]),
    ).toEqual([
      [10_000, 'ok'],
      [80_000, 'near-limit'],
      [99_999, 'near-limit'],
      [100_000, 'over-limit'],
    ]);
  });

  it('clears near-limit only below 70 % (hysteresis)', () => {
    expect(run([usage(85_000), usage(75_000), usage(69_999), usage(75_000)]).map((s) => s.level)).toEqual([
      'near-limit',
      'near-limit',
      'ok',
      'ok',
    ]);
  });

  it('counts a message id once: parallel tool calls share it', () => {
    const states = run([usage(50_000, 'msg_a'), usage(90_000, 'msg_a'), usage(60_000, 'msg_b')]);
    expect(states.map((s) => s.tokens)).toEqual([50_000, 50_000, 60_000]);
    expect(states[1]).toBe(states[0]);
  });

  it('counts a compaction and changes nothing else; the next request shows the fill it left', () => {
    const states = run([usage(95_000), compaction, usage(30_000)]);
    expect(states[1]).toMatchObject({ tokens: 95_000, level: 'near-limit', compactions: 1 });
    expect(states[2]).toMatchObject({ tokens: 30_000, level: 'ok', compactions: 1, maxTokens: 95_000 });
  });

  it('ignores a line without usage or compaction (a subagent message, a tool result)', () => {
    const start = initialContextState(100_000);
    expect(contextStateOf(start, { usage: null, compaction: null })).toBe(start);
  });
});
