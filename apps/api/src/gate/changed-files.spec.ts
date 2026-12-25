import { VcsError, type ChangedFile, type RepoRef, type VcsAdapter } from '@worker/vcs';
import { changedPathsOf } from './changed-files';

const REF: RepoRef = { provider: 'github', owner: 'acme', name: 'app', externalId: '1' };

const file = (path: string, previousPath: string | null = null): ChangedFile => ({
  path,
  previousPath,
  status: previousPath === null ? 'modified' : 'renamed',
  additions: 1,
  deletions: 0,
});

/** Only `pullRequests.files` is read. */
const vcsWith = (files: VcsAdapter['pullRequests']['files']): VcsAdapter =>
  ({ pullRequests: { files } }) as unknown as VcsAdapter;

describe('changedPathsOf', () => {
  it('lists every path, a renamed file’s old one too', async () => {
    const vcs = vcsWith(async () => ({ items: [file('a.ts'), file('b.ts', 'auth/b.ts')], nextPage: null }));
    expect(await changedPathsOf(vcs, REF, 7)).toEqual({
      paths: ['a.ts', 'b.ts', 'auth/b.ts'],
      reasons: [],
      failed: false,
    });
  });

  it('says a longer list was not read whole', async () => {
    const vcs = vcsWith(async () => ({ items: [file('a.ts')], nextPage: 2 }));
    expect(await changedPathsOf(vcs, REF, 7)).toMatchObject({
      paths: ['a.ts'],
      unlistedFiles: 'the console reads only the first 100 changed files',
      reasons: [{ code: 'files-unlisted' }],
      failed: false,
    });
  });

  it('turns a provider failure into a reason and rethrows a bug', async () => {
    const down = vcsWith(async () =>
      Promise.reject(
        new VcsError('unavailable', { type: 'vcs-down', title: 'Down', status: 502, detail: 'down' }),
      ),
    );
    expect(await changedPathsOf(down, REF, 7)).toMatchObject({
      paths: [],
      reasons: [{ code: 'files-unlisted' }],
      failed: true,
    });
    const broken = vcsWith(async () => Promise.reject(new TypeError('bug')));
    await expect(changedPathsOf(broken, REF, 7)).rejects.toThrow(TypeError);
  });
});
