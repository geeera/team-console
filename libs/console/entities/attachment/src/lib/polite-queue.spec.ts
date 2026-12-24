import { HOLD_MS, PoliteQueue, SETTLE_MS } from './polite-queue';

describe('PoliteQueue', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const said: string[] = [];
    const queue = new PoliteQueue({
      announce: async (text: string) => {
        said.push(text);
      },
    });
    return { said, queue };
  }

  it('joins what arrives together, and lets what comes meanwhile wait its turn', () => {
    const { said, queue } = setup();
    queue.say('two files');
    queue.say('a: ready');
    expect(said).toEqual([]);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(said).toEqual(['two files. a: ready']);
    queue.say('b: ready');
    queue.say('c: failed');
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(said).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(said).toEqual(['two files. a: ready', 'b: ready. c: failed']);
    vi.advanceTimersByTime(HOLD_MS * 5);
    expect(said).toHaveLength(2);
    queue.say('d: ready');
    vi.advanceTimersByTime(SETTLE_MS);
    expect(said).toHaveLength(3);
  });

  it('forgets what was not said once it no longer matters', () => {
    const { said, queue } = setup();
    queue.say('a: ready');
    queue.clear();
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(said).toEqual([]);
  });
});
