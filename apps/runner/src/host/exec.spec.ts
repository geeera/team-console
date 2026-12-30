import { ExecTimeoutError, hostExec } from './exec';

describe('hostExec', () => {
  it('answers the exit code and output of a command that ends in time', async () => {
    await expect(hostExec('/bin/sh', ['-c', 'echo out; exit 3'], { timeoutMs: 10_000 })).resolves.toEqual({
      code: 3,
      stdout: 'out\n',
    });
  });

  it('answers what the command wrote to stderr only when asked', async () => {
    const script = ['-c', 'echo out; echo why >&2; exit 1'];
    await expect(hostExec('/bin/sh', script)).resolves.toEqual({ code: 1, stdout: 'out\n' });
    await expect(hostExec('/bin/sh', script, { captureStderr: true })).resolves.toEqual({
      code: 1,
      stdout: 'out\n',
      stderr: 'why\n',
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
