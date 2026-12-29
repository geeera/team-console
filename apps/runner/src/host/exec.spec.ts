import { ExecTimeoutError, hostExec } from './exec';

describe('hostExec', () => {
  it('answers the exit code and output of a command that ends in time', async () => {
    await expect(hostExec('/bin/sh', ['-c', 'echo out; exit 3'], { timeoutMs: 10_000 })).resolves.toEqual({
      code: 3,
      stdout: 'out\n',
    });
  });

  it('gives up on a command that does not end in time, even when a child holds its output open', async () => {
    const started = Date.now();
    // The sleep keeps stdout open after the shell is killed, as a job user's process does behind sudo.
    const hanging = hostExec('/bin/sh', ['-c', 'sleep 5 & wait'], { timeoutMs: 100 });
    await expect(hanging).rejects.toBeInstanceOf(ExecTimeoutError);
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});
