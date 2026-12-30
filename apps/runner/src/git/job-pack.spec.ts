import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { fixtureGit, makeFixtureRepo } from '../testing/job-fixture';
import {
  HAND_OVER_LIMITS,
  bundleArgsOf,
  receiveBundle,
  repositoryOfPack,
  tipOfBundleHeader,
  type BundleSource,
  type HandOverLimits,
} from './job-pack';
import { scratchGitEnv } from './token-git-env';

const SHA = 'a'.repeat(40);
const exitedWith = (exitCode: number): BundleSource['exited'] => Promise.resolve({ exitCode, signal: null });

describe('a job’s commits on their way in (#1371)', { timeout: 30_000 }, () => {
  let template: string;
  let dir: string;
  let clone: string;
  let mirror: string;
  let env: Record<string, string>;

  beforeAll(async () => {
    template = await mkdtemp(join(tmpdir(), 'pack-'));
    const upstream = makeFixtureRepo(join(template, 'upstream'));
    fixtureGit(['clone', '-q', '--mirror', upstream, join(template, 'mirror')]);
    fixtureGit(['clone', '-q', upstream, join(template, 'clone')]);
    await mkdir(join(template, 'home'));
  });

  afterAll(async () => {
    await rm(template, { recursive: true, force: true });
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pack-'));
    await cp(template, dir, { recursive: true });
    mirror = join(dir, 'mirror');
    clone = join(dir, 'clone');
    env = scratchGitEnv(process.env, join(dir, 'home'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function commit(name: string, content: string): Promise<string> {
    await writeFile(join(clone, name), content);
    fixtureGit(['add', '.'], clone);
    fixtureGit(['commit', '-q', '-m', name], clone);
    return fixtureGit(['rev-parse', 'HEAD'], clone).trim();
  }

  function bundleOfClone(): BundleSource {
    const child = spawn('git', bundleArgsOf(clone), { env, stdio: ['ignore', 'pipe', 'ignore'] });
    return {
      stdout: child.stdout,
      exited: new Promise((resolve) => {
        child.once('exit', (exitCode, signal) => resolve({ exitCode, signal }));
      }),
    };
  }

  const packPath = (): string => join(dir, 'new.pack');
  const receiveWith = (source: BundleSource, limits: Partial<HandOverLimits> = {}): Promise<string> =>
    receiveBundle(source, packPath(), { ...HAND_OVER_LIMITS, ...limits });
  const takeIn = async (tip: string): Promise<string> => {
    const repository = join(dir, 'repo');
    await repositoryOfPack({ repository, packPath: packPath(), mirror, tip }, env, HAND_OVER_LIMITS);
    return repository;
  };

  it('takes in exactly the new commits, on top of the mirror', async () => {
    await commit('one.txt', '1\n');
    const tip = await commit('two.txt', '2\n');

    await expect(receiveWith(bundleOfClone())).resolves.toBe(tip);
    const repository = await takeIn(tip);

    expect(fixtureGit(['--git-dir', repository, 'log', '--format=%s', tip]).trim().split('\n')).toEqual([
      'two.txt',
      'one.txt',
      'init',
    ]);
  });

  it('says so when the clone has nothing new', async () => {
    await expect(receiveWith(bundleOfClone())).rejects.toMatchObject({ reason: 'push-nothing-new' });
  });

  it('refuses a commit whose files are in neither the pack nor the mirror', async () => {
    const tip = await commit('one.txt', '1\n');
    const commitOnly = spawn('git', ['-C', clone, 'pack-objects', '--stdout', '-q'], {
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    commitOnly.stdin.end(`${tip}\n`);
    const pack: Buffer[] = [];
    for await (const chunk of commitOnly.stdout) {
      pack.push(chunk as Buffer);
    }
    const bundle = Buffer.concat([Buffer.from(`# v2 git bundle\n${tip} HEAD\n\n`), ...pack]);

    await receiveWith({ stdout: Readable.from([bundle]), exited: exitedWith(0) });
    await expect(takeIn(tip)).rejects.toMatchObject({ reason: 'push-commits-refused' });
  });

  it('refuses a tree git would not check out safely', async () => {
    const blob = fixtureGit(['hash-object', '-w', 'README.md'], clone).trim();
    const entry = Buffer.concat([Buffer.from('100644 .git\0'), Buffer.from(blob, 'hex')]);
    await writeFile(join(dir, 'tree'), entry);
    const tree = fixtureGit(
      ['hash-object', '-t', 'tree', '-w', '--literally', join(dir, 'tree')],
      clone,
    ).trim();
    const tip = fixtureGit(['commit-tree', tree, '-p', 'HEAD', '-m', 'planted'], clone).trim();
    fixtureGit(['update-ref', 'HEAD', tip], clone);

    await expect(receiveWith(bundleOfClone())).resolves.toBe(tip);
    await expect(takeIn(tip)).rejects.toMatchObject({ reason: 'push-commits-refused' });
  });

  it('refuses a header naming a commit the pack does not hold', async () => {
    await commit('one.txt', '1\n');
    await receiveWith(bundleOfClone());
    await expect(takeIn(SHA)).rejects.toMatchObject({ reason: 'push-commits-refused' });
  });

  it.each([
    ['bytes', { packBytes: 64 }],
    ['objects', { objects: 1 }],
  ])('stops at the limit of %s', async (_label, limits) => {
    await commit('one.txt', '1\n');
    await expect(receiveWith(bundleOfClone(), limits)).rejects.toMatchObject({ reason: 'push-too-large' });
  });

  it('does not wait for a writer that stalls', async () => {
    const stalled = new PassThrough();
    stalled.write('# v2 git bundle\n');
    await expect(
      receiveWith({ stdout: stalled, exited: new Promise(() => undefined) }, { timeMs: 50 }),
    ).rejects.toMatchObject({ reason: 'push-timeout' });
    expect(stalled.destroyed).toBe(true);
  });

  it('ends with the job', async () => {
    const gone = new AbortController();
    const received = receiveBundle(
      { stdout: new PassThrough(), exited: new Promise(() => undefined) },
      packPath(),
      HAND_OVER_LIMITS,
      gone.signal,
    );
    gone.abort();
    await expect(received).rejects.toMatchObject({ reason: 'push-timeout' });
  });

  it('reads a header that arrives byte by byte', async () => {
    const tip = await commit('one.txt', '1\n');
    const bytes = await readAll(bundleOfClone().stdout);
    const drip = Readable.from([...bytes].map((byte) => Buffer.from([byte])));
    await expect(receiveWith({ stdout: drip, exited: exitedWith(0) })).resolves.toBe(tip);
    expect((await readFile(packPath())).equals(bytes.subarray(bytes.indexOf('PACK')))).toBe(true);
  });

  it('refuses a bundle whose writer failed', async () => {
    await commit('one.txt', '1\n');
    const bytes = await readAll(bundleOfClone().stdout);
    await expect(
      receiveWith({ stdout: Readable.from([bytes]), exited: exitedWith(1) }),
    ).rejects.toMatchObject({ reason: 'push-commits-unreadable' });
  });

  it.each([
    ['no bundle', 'hello\n\nPACK'],
    ['no pack', `# v2 git bundle\n${SHA} HEAD\n\nnot a pack at all`],
    ['a cut pack header', `# v2 git bundle\n${SHA} HEAD\n\nPACK`],
    ['a header that never ends', `# v2 git bundle\n${'-'.repeat(300 * 1024)}`],
  ])('refuses %s', async (_label, text) => {
    await expect(
      receiveWith({ stdout: Readable.from([Buffer.from(text)]), exited: exitedWith(0) }),
    ).rejects.toMatchObject({ reason: 'push-commits-unreadable' });
  });
});

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

describe('tipOfBundleHeader', () => {
  it('takes prerequisites and the one HEAD', () => {
    expect(tipOfBundleHeader(`# v2 git bundle\n-${'b'.repeat(40)} base\n${SHA} HEAD`)).toBe(SHA);
  });

  it.each([
    `# v3 git bundle\n@object-format=sha256\n${SHA} HEAD`,
    `# v2 git bundle\n${SHA} refs/heads/main`,
    `# v2 git bundle\n${SHA} HEAD\n${SHA} refs/tags/v1`,
    `# v2 git bundle\n${SHA.toUpperCase()} HEAD`,
    '',
  ])('refuses %j', (header) => {
    expect(() => tipOfBundleHeader(header)).toThrow(/git bundle/);
  });

  it('tells a bundle of nothing from a broken one', () => {
    expect(() => tipOfBundleHeader(`# v2 git bundle\n-${SHA}`)).toThrow(/no commit/);
  });
});
