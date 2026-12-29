import { createServer } from 'node:net';
import { freePort, PortTakenError, START_ATTEMPTS, startOnFreePort } from './free-port';

/** Ports 5001, 5002, … by attempt, and a server that finds the ones in `taken` in use. */
function harness(taken: readonly number[]) {
  const tried: number[] = [];
  return {
    tried,
    pickPort: (attempt: number) => Promise.resolve(5000 + attempt),
    start: (port: number) => {
      tried.push(port);
      return taken.includes(port)
        ? Promise.reject(new PortTakenError(`Address already in use (127.0.0.1:${String(port)})`))
        : Promise.resolve(`up on ${String(port)}`);
    },
  };
}

describe('startOnFreePort (#1654)', () => {
  it('starts once when the port is still free', async () => {
    const { tried, pickPort, start } = harness([]);
    await expect(startOnFreePort(pickPort, start)).resolves.toBe('up on 5001');
    expect(tried).toEqual([5001]);
  });

  it('tries a new port when the first was taken before the server bound it', async () => {
    const { tried, pickPort, start } = harness([5001]);
    await expect(startOnFreePort(pickPort, start)).resolves.toBe('up on 5002');
    expect(tried).toEqual([5001, 5002]);
  });

  it('gives up after a fixed number of taken ports, with the last failure', async () => {
    const { tried, pickPort, start } = harness([5001, 5002, 5003, 5004, 5005]);
    await expect(startOnFreePort(pickPort, start)).rejects.toThrow(
      `Address already in use (127.0.0.1:${String(5000 + START_ATTEMPTS)})`,
    );
    expect(tried).toHaveLength(START_ATTEMPTS);
  });

  it('throws any other failure at once', async () => {
    const tried: number[] = [];
    const failure = new Error('the api exited during start: no such table');
    await expect(
      startOnFreePort(
        (attempt) => Promise.resolve(5000 + attempt),
        (port) => {
          tried.push(port);
          return Promise.reject(failure);
        },
      ),
    ).rejects.toBe(failure);
    expect(tried).toEqual([5001]);
  });
});

describe('freePort', () => {
  it('answers a port a server can bind', async () => {
    const port = await freePort();
    const server = createServer();
    await new Promise<void>((done, fail) => {
      server.once('error', fail);
      server.listen(port, '127.0.0.1', done);
    });
    await new Promise((done) => server.close(done));
    expect(port).toBeGreaterThan(1024);
  });
});
