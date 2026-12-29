import { JobEnd } from './job-end';

const failWith = (message: string) => async (): Promise<void> => {
  throw new Error(message);
};

describe('JobEnd', () => {
  let errors: string[];
  let end: JobEnd;

  beforeEach(() => {
    errors = [];
    end = new JobEnd((error) => errors.push(error instanceof Error ? error.message : 'unknown'));
  });

  it('runs every step once, however often the end is asked for', async () => {
    const ran: string[] = [];
    end.add('first', async () => void ran.push('first'));
    end.add('second', async () => void ran.push('second'));
    await Promise.all([end.run(), end.run()]);
    await end.run();
    expect(ran).toEqual(['first', 'second']);
    expect(errors).toEqual([]);
  });

  it('reports a step that fails and still runs the others', async () => {
    const ran: string[] = [];
    end.add('broken', failWith('no answer'));
    end.add('next', async () => void ran.push('next'));
    await end.run();
    expect(ran).toEqual(['next']);
    expect(errors).toEqual(['no answer']);
  });

  it('gives up on a step that never ends, without holding up one that does', async () => {
    const ran: string[] = [];
    end.add('stuck', () => new Promise<void>(() => undefined), 20);
    end.add('next', async () => void ran.push('next'));
    await end.run();
    expect(ran).toEqual(['next']);
    expect(errors).toEqual(['stuck did not end within 20 ms']);
  });

  it('waits for a step without a limit', async () => {
    vi.useFakeTimers();
    try {
      let release = (): void => undefined;
      end.add('settle', () => new Promise<void>((resolve) => (release = resolve)), null);
      let isOver = false;
      const over = end.run().then(() => (isOver = true));
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(isOver).toBe(false);
      release();
      await over;
      expect(errors).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a step added after the end, which would never run', async () => {
    await end.run();
    expect(() => end.add('late', async () => undefined)).toThrow('late would never run');
  });
});
