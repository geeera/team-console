import { KeyedLock } from './keyed-lock';

describe('KeyedLock', () => {
  const deferred = (): { promise: Promise<void>; resolve: () => void } => {
    let resolve = (): void => undefined;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };

  it('runs the work of one key one at a time, in the order it was asked for', async () => {
    const lock = new KeyedLock();
    const gate = deferred();
    const seen: string[] = [];
    const first = lock.run('a', async () => {
      seen.push('first starts');
      await gate.promise;
      seen.push('first ends');
      return 1;
    });
    const second = lock.run('a', async () => {
      seen.push('second');
      return 2;
    });
    const third = lock.run('a', async () => {
      seen.push('third');
      return 3;
    });
    gate.resolve();
    await expect(Promise.all([first, second, third])).resolves.toEqual([1, 2, 3]);
    expect(seen).toEqual(['first starts', 'first ends', 'second', 'third']);
  });

  it('does not hold up another key', async () => {
    const lock = new KeyedLock();
    const gate = deferred();
    const held = lock.run('a', () => gate.promise);
    await expect(lock.run('b', async () => 'done')).resolves.toBe('done');
    gate.resolve();
    await held;
  });

  it('gives a failure to its own caller only, and lets the next one run', async () => {
    const lock = new KeyedLock();
    const failing = lock.run('a', async () => {
      throw new Error('no');
    });
    const next = lock.run('a', async () => 'ran');
    await expect(failing).rejects.toThrow('no');
    await expect(next).resolves.toBe('ran');
  });
});
