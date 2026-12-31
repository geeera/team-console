import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClaimRepositoryDto } from '@shared/contracts';
import type { GitHubRepository } from '../client/github-repository';
import { pathExists } from '../config/private-files';
import { loadRunnerConfig, saveRunnerConfig } from '../config/config';
import { runnerConfigFor } from '../testing/job-fixture';
import {
  REPOSITORY_PINS_FILE,
  acceptRepository,
  acceptedRepositoriesOf,
  projectRepositoryOf,
  type ProjectRepositoryInput,
} from './project-repository';
import { mirrorPathOf } from './workspace';

const PRODUCT = { id: 7, fullName: 'Acme/product' };
const URL_OF_PRODUCT = 'https://github.com/Acme/product.git';

describe('projectRepositoryOf (#1612)', () => {
  let home: string;
  let accepted: { repository: ClaimRepositoryDto; renamed: boolean }[];
  let asked: number[];
  /** What GitHub answers per id; an id it does not name is private to an anonymous caller. */
  let github: Record<number, GitHubRepository>;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'tcr-repo-'));
    accepted = [];
    asked = [];
    github = { 7: { fullName: 'Acme/product', ownerId: 70 } };
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  const resolved = (
    offered: unknown,
    {
      configured,
      ...overrides
    }: Partial<ProjectRepositoryInput> & { configured?: Readonly<Record<string, string>> | undefined } = {},
  ) =>
    projectRepositoryOf({
      home,
      slug: 'product',
      readConfigured: async () => configured,
      offered,
      lookup: async (id) => {
        asked.push(id);
        return github[id] ?? null;
      },
      onAccepted: (repository, renamed) => accepted.push({ repository, renamed }),
      ...overrides,
    });
  const resolve = async (...input: Parameters<typeof resolved>): Promise<string> =>
    (await resolved(...input)).url;
  const pinsPath = () => join(home, REPOSITORY_PINS_FILE);
  const pins = () => readFile(pinsPath(), 'utf8');
  const refusal = (reason: string) => expect.objectContaining({ name: 'LaunchRefusal', reason });

  it('takes the address of config.json, whatever the console names, and remembers nothing', async () => {
    const configured = { product: 'https://git.example/own.git' };
    await expect(resolve(PRODUCT, { configured })).resolves.toBe('https://git.example/own.git');
    expect(asked).toEqual([]);
    await expect(pathExists(pinsPath())).resolves.toBe(false);
  });

  it('accepts one GitHub owner when the first jobs of two projects start together', async () => {
    github[8] = { fullName: 'Other/tool', ownerId: 80 };
    const [first, second] = await Promise.allSettled([
      resolve(PRODUCT),
      resolve({ id: 8, fullName: 'Other/tool' }, { slug: 'tool' }),
    ]);
    expect(first).toEqual({ status: 'fulfilled', value: URL_OF_PRODUCT });
    expect(second).toEqual({ status: 'rejected', reason: refusal('repository-owner-changed') });
    expect(accepted).toEqual([{ repository: PRODUCT, renamed: false }]);
    expect(JSON.parse(await pins())).toEqual({
      schema: 1,
      owner: { id: 70, login: 'Acme' },
      repositories: { product: PRODUCT },
    });
  });

  it('keeps both entries when the first jobs of two projects of one owner start together', async () => {
    const tool = { id: 8, fullName: 'Acme/tool' };
    github[8] = { fullName: 'Acme/tool', ownerId: 70 };
    await Promise.all([resolve(PRODUCT), resolve(tool, { slug: 'tool' })]);
    expect(JSON.parse(await pins())).toMatchObject({ repositories: { product: PRODUCT, tool } });
  });

  it('takes what `repository accept` wrote while GitHub was asked, and remembers nothing', async () => {
    let configured: Record<string, string> = {};
    const resolved = resolve(PRODUCT, {
      readConfigured: async () => configured,
      lookup: async () => {
        configured = { product: 'https://github.com/Acme/moved.git' };
        return { fullName: 'Acme/product', ownerId: 70 };
      },
    });
    await expect(resolved).resolves.toBe('https://github.com/Acme/moved.git');
    await expect(pathExists(pinsPath())).resolves.toBe(false);
  });

  it('holds a first job to the owner `repository accept` vouched for while GitHub was asked', async () => {
    let configured: Record<string, string> = {};
    const resolved = resolve(PRODUCT, {
      readConfigured: async () => configured,
      lookup: async () => {
        configured = { tool: 'https://github.com/Other/tool.git' };
        return { fullName: 'Acme/product', ownerId: 70 };
      },
    });
    await expect(resolved).rejects.toEqual(refusal('repository-owner-changed'));
  });

  it('builds the GitHub address of a repository the console names, and remembers it privately', async () => {
    await expect(resolve(PRODUCT)).resolves.toBe(URL_OF_PRODUCT);
    expect(JSON.parse(await pins())).toEqual({
      schema: 1,
      owner: { id: 70, login: 'Acme' },
      repositories: { product: PRODUCT },
    });
    expect((await stat(pinsPath())).mode & 0o777).toBe(0o600);
    expect(accepted).toEqual([{ repository: PRODUCT, renamed: false }]);
  });

  it('takes the same repository again without asking GitHub, and keeps the first spelling', async () => {
    await resolve(PRODUCT);
    await expect(resolve({ id: 7, fullName: 'acme/Product' })).resolves.toBe(URL_OF_PRODUCT);
    expect(asked).toEqual([7]);
    expect(accepted).toHaveLength(1);
  });

  it('accepts a project added later under the same owner, a private one too', async () => {
    await resolve(PRODUCT);
    await expect(resolve({ id: 8, fullName: 'acme/second' }, { slug: 'second' })).resolves.toBe(
      'https://github.com/acme/second.git',
    );
  });

  it('refuses when neither config.json nor the console names one', async () => {
    await expect(resolve(undefined)).rejects.toEqual(refusal('repository-not-configured'));
    await expect(resolve(undefined, { slug: 'constructor', configured: {} })).rejects.toEqual(
      refusal('repository-not-configured'),
    );
  });

  it.each([
    null,
    'https://github.com/acme/product',
    { id: 0, fullName: 'acme/product' },
    { id: 1.5, fullName: 'acme/product' },
    { id: '7', fullName: 'acme/product' },
    { id: 2 ** 53, fullName: 'acme/product' },
    { id: 7, fullName: 'acme/../x' },
    { id: 7, fullName: 'acme/%2e%2e' },
    { id: 7, fullName: 'acme/pro duct' },
    { id: 7, fullName: 'acme/product.git' },
    { id: 7, fullName: 'acme/product', url: 'https://elsewhere.example' },
  ])('refuses the malformed %j before it asks or writes anything', async (offered) => {
    await expect(resolve(offered)).rejects.toEqual(refusal('repository-not-configured'));
    expect(asked).toEqual([]);
    await expect(pathExists(pinsPath())).resolves.toBe(false);
  });

  it('refuses another repository for a known project and leaves what it remembered', async () => {
    await resolve(PRODUCT);
    const before = await pins();
    github[9] = { fullName: 'Acme/other', ownerId: 70 };
    await expect(resolve({ id: 9, fullName: 'Acme/other' })).rejects.toEqual(refusal('repository-changed'));
    await expect(pins()).resolves.toBe(before);
  });

  it('refuses a first repository GitHub knows by another name', async () => {
    await expect(resolve({ id: 7, fullName: 'acme/decoy' })).rejects.toEqual(refusal('repository-changed'));
    await expect(pathExists(pinsPath())).resolves.toBe(false);
  });

  it('follows a rename GitHub confirms, and drops the mirror of the old address', async () => {
    await resolve(PRODUCT);
    await mkdir(mirrorPathOf(home, 'product'), { recursive: true });
    github[7] = { fullName: 'Acme/renamed', ownerId: 70 };
    await expect(resolve({ id: 7, fullName: 'Acme/renamed' })).resolves.toBe(
      'https://github.com/Acme/renamed.git',
    );
    await expect(pathExists(mirrorPathOf(home, 'product'))).resolves.toBe(false);
    expect(accepted[1]).toEqual({ repository: { id: 7, fullName: 'Acme/renamed' }, renamed: true });
  });

  it('refuses a rename GitHub does not confirm', async () => {
    await resolve(PRODUCT);
    github = {};
    await expect(resolve({ id: 7, fullName: 'Acme/renamed' })).rejects.toEqual(refusal('repository-changed'));
  });

  it('refuses a repository of another owner, by GitHub’s id or, for a private one, by name', async () => {
    await resolve(PRODUCT);
    github[9] = { fullName: 'mallory/x', ownerId: 90 };
    for (const offered of [
      { id: 9, fullName: 'mallory/x' },
      { id: 10, fullName: 'mallory/private' },
    ]) {
      await expect(resolve(offered, { slug: 'x' })).rejects.toEqual(refusal('repository-owner-changed'));
    }
    // A login someone else took over since: the id decides.
    github[11] = { fullName: 'Acme/taken', ownerId: 91 };
    await expect(resolve({ id: 11, fullName: 'Acme/taken' }, { slug: 'x' })).rejects.toEqual(
      refusal('repository-owner-changed'),
    );
  });

  // A computer set up by hand has addresses in config.json and nothing remembered yet.
  it('accepts only the owners config.json names, once it names a GitHub repository', async () => {
    const configured = { app: 'https://github.com/Acme/app.git', tools: 'https://GitHub.com/umbrella/tools' };
    github[9] = { fullName: 'mallory/x', ownerId: 90 };
    github[12] = { fullName: 'umbrella/new', ownerId: 120 };
    const refused = refusal('repository-owner-changed');
    await expect(resolve({ id: 9, fullName: 'mallory/x' }, { slug: 'x', configured })).rejects.toEqual(
      refused,
    );
    await expect(resolve({ id: 10, fullName: 'mallory/private' }, { slug: 'x', configured })).rejects.toEqual(
      refused,
    );
    await expect(pathExists(pinsPath())).resolves.toBe(false);

    await expect(resolve({ id: 7, fullName: 'acme/product' }, { configured })).resolves.toBe(
      'https://github.com/acme/product.git',
    );
    await expect(resolve({ id: 12, fullName: 'umbrella/new' }, { slug: 'new', configured })).resolves.toBe(
      'https://github.com/umbrella/new.git',
    );
    expect(JSON.parse(await pins())).toMatchObject({ owner: { id: 70, login: 'acme' } });
    await expect(resolve({ id: 9, fullName: 'mallory/x' }, { slug: 'x', configured })).rejects.toEqual(
      refused,
    );
  });

  it('takes a private repository of an owner config.json names beside the remembered one', async () => {
    await resolve(PRODUCT);
    const configured = { tools: 'https://github.com/umbrella/tools.git' };
    await expect(
      resolve({ id: 13, fullName: 'umbrella/private' }, { slug: 'private', configured }),
    ).resolves.toBe('https://github.com/umbrella/private.git');
    expect(JSON.parse(await pins())).toMatchObject({ owner: { id: 70, login: 'Acme' } });
  });

  it('does not let config.json excuse an accepted login that someone else took over', async () => {
    await resolve(PRODUCT);
    github[11] = { fullName: 'Acme/taken', ownerId: 91 };
    await expect(
      resolve(
        { id: 11, fullName: 'Acme/taken' },
        { slug: 'x', configured: { app: 'https://github.com/acme/app.git' } },
      ),
    ).rejects.toEqual(refusal('repository-owner-changed'));
  });

  it('refuses a known repository that moved to another owner', async () => {
    await resolve(PRODUCT);
    github[7] = { fullName: 'mallory/product', ownerId: 90 };
    await expect(resolve({ id: 7, fullName: 'mallory/product' })).rejects.toEqual(
      refusal('repository-owner-changed'),
    );
  });

  it('learns the owner’s id once GitHub can confirm one', async () => {
    await resolve({ id: 8, fullName: 'acme/private' }, { slug: 'private' });
    expect(JSON.parse(await pins())).toMatchObject({ owner: { id: null, login: 'acme' } });
    await resolve(PRODUCT);
    expect(JSON.parse(await pins())).toMatchObject({ owner: { id: 70, login: 'Acme' } });
  });

  it('lets the admin accept another owner’s repository while the service runs, its owner with it', async () => {
    await resolve(PRODUCT);
    await saveRunnerConfig(home, runnerConfigFor('/unused', { repositories: {} }));
    const other = { id: 9, fullName: 'umbrella/x' };
    github[9] = { fullName: 'umbrella/x', ownerId: 90 };
    github[14] = { fullName: 'umbrella/y', ownerId: 90 };
    await expect(resolve(other, { slug: 'extra' })).rejects.toEqual(refusal('repository-owner-changed'));
    await mkdir(mirrorPathOf(home, 'extra'), { recursive: true });

    await acceptRepository(home, 'extra', 'umbrella/x');

    const configured = (await loadRunnerConfig(home)).repositories;
    await expect(pathExists(mirrorPathOf(home, 'extra'))).resolves.toBe(false);
    await expect(resolve(other, { slug: 'extra', configured })).resolves.toBe(
      'https://github.com/umbrella/x.git',
    );
    await expect(resolve({ id: 14, fullName: 'umbrella/y' }, { slug: 'y', configured })).resolves.toBe(
      'https://github.com/umbrella/y.git',
    );
  });

  it('tells the admin what this computer accepts now: nothing, the remembered address, then config.json’s', async () => {
    await saveRunnerConfig(home, runnerConfigFor('/unused', { repositories: {} }));
    await expect(acceptedRepositoriesOf(home, 'product')).resolves.toEqual({ address: null, owners: [] });

    await resolve(PRODUCT);
    await expect(acceptedRepositoriesOf(home, 'product')).resolves.toEqual({
      address: URL_OF_PRODUCT,
      owners: ['acme'],
    });

    await acceptRepository(home, 'product', 'umbrella/product');
    await expect(acceptedRepositoriesOf(home, 'product')).resolves.toEqual({
      address: 'https://github.com/umbrella/product.git',
      owners: ['acme', 'umbrella'],
    });
    await expect(acceptedRepositoriesOf(home, 'constructor')).resolves.toMatchObject({ address: null });
  });

  it.each([
    ['not JSON', '{'],
    ['another shape', '{"schema":1,"owner":null,"repositories":{}}'],
    ['a bad pin', '{"schema":1,"owner":{"id":70,"login":"acme"},"repositories":{"product":{"id":0}}}'],
  ])('refuses every repository while the file is damaged: %s', async (_, content) => {
    await writeFile(pinsPath(), content, { mode: 0o600 });
    await expect(resolve(PRODUCT)).rejects.toEqual(refusal('repository-pins-unreadable'));
    await expect(pins()).resolves.toBe(content);
  });

  it('refuses a file others can read', async () => {
    await resolve(PRODUCT);
    await chmod(pinsPath(), 0o644);
    await expect(resolve(PRODUCT)).rejects.toEqual(refusal('repository-pins-unreadable'));
  });
});
