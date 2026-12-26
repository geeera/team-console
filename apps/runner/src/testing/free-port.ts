import { createServer } from 'node:net';

/**
 * A port the system says is free, for a server that binds it later. Between this answer and that bind another process
 * can take the port (#1654), so a server that needs one starts through `startOnFreePort`.
 */
export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === 'object' && address !== null ? done(address.port) : fail(new Error('no port')),
      );
    });
  });
}

/** The server found its port taken: the one failed start that another port can cure. */
export class PortTakenError extends Error {
  override readonly name = 'PortTakenError';
}

/** Losing the port is rare; three in a row mean something else is wrong. */
export const START_ATTEMPTS = 3;

/**
 * Starts a server, on a new port each time it answers `PortTakenError`, at most `START_ATTEMPTS` times. Any other
 * failure is thrown at once. `pickPort` is told which attempt it picks for, from 1.
 */
export async function startOnFreePort<T>(
  pickPort: (attempt: number) => Promise<number>,
  start: (port: number) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await pickPort(attempt);
    try {
      return await start(port);
    } catch (error: unknown) {
      if (!(error instanceof PortTakenError) || attempt >= START_ATTEMPTS) {
        throw error;
      }
    }
  }
}
