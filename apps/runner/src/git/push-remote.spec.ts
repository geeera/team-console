import { pushArgsOf } from './push-remote';

const SHA = 'a'.repeat(40);
const url = 'https://github.com/acme/product.git';

describe('the runner’s push of a job’s branch (#1371)', () => {
  it.each([
    ['absent' as const, ''],
    ['b'.repeat(40), 'b'.repeat(40)],
  ])('pushes one refspec under a lease on %s', (expected, lease) => {
    const args = pushArgsOf('/scratch/repo', url, { branch: 'feature/1-x', tip: SHA, expected });
    expect(args).toContain(`--force-with-lease=refs/heads/feature/1-x:${lease}`);
    expect(args.slice(args.indexOf('--'))).toEqual(['--', url, `${SHA}:refs/heads/feature/1-x`]);
    expect(args).toEqual(expect.arrayContaining(['--atomic', '--no-follow-tags', '--no-verify']));
  });
});
