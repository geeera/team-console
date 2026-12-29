import { GitError } from './git';
import { assertPatchedGit, isPatchedGit } from './patched-git';

describe('the git that reads a job’s commits (#1371)', () => {
  it.each([
    'git version 2.43.7',
    'git version 2.47.3',
    'git version 2.50.1',
    'git version 2.50.1 (Apple Git-155)',
    'git version 2.51.0',
    'git version 2.54.0\n',
    'git version 2.51.0.windows.1',
    'git version 3.0.0',
  ])('takes %s', (line) => {
    expect(isPatchedGit(line)).toBe(true);
  });

  it.each([
    'git version 2.39.5 (Apple Git-154)',
    'git version 2.42.9',
    'git version 2.43.6',
    'git version 2.49.0',
    'git version 2.50.0',
    'git version 2.50.1-rc1',
    'git version 1.9.5',
    'git version unknown',
    '',
  ])('refuses "%s"', (line) => {
    expect(isPatchedGit(line)).toBe(false);
  });

  it('names what it found and what is needed, and refuses a git it cannot run', async () => {
    await expect(
      assertPatchedGit({}, async () => 'git version 2.39.5 (Apple Git-154)\n'),
    ).rejects.toMatchObject({
      reason: 'git-too-old',
      message: expect.stringMatching(/2\.39\.5.*2\.50\.1 or later/),
    });
    await expect(
      assertPatchedGit({}, async () => {
        throw new GitError('--version', 1);
      }),
    ).rejects.toMatchObject({ reason: 'git-too-old' });
    await expect(assertPatchedGit({}, async () => 'git version 2.54.0\n')).resolves.toBeUndefined();
  });
});
