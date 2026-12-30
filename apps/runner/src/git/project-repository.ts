import { join } from 'node:path';
import {
  RUNNER_BINARY,
  isClaimRepository,
  isValidSlug,
  repoFullNameParts,
  type ClaimRepositoryDto,
} from '@shared/contracts';
import type { GitHubRepositoryLookup } from '../client/github-repository';
import { loadRunnerConfig, updateRunnerConfig } from '../config/config';
import { pathExists, readPrivateFile, replacePrivateFile } from '../config/private-files';
import { KeyedLock } from '../host/keyed-lock';
import { LaunchRefusal } from '../jobs/refusal';
import { removeMirror } from './workspace';

/**
 * Which repository a project's job runs on (#1612). Its code runs with the owner's Claude credential, so the console
 * does not simply choose it: `config.json` wins, and a repository the console names is held to what this computer
 * accepted first. The accepted GitHub owners are those config.json names, else the first one the console names. The
 * pins live in the runner's home, 0600, where no job can read or write. Jobs may start
 * beside each other, so one lock holds the read, the decision and the write together.
 */

export const REPOSITORY_PINS_FILE = 'repositories.json';

interface RepositoryPins {
  readonly schema: 1;
  /** `id` is null while GitHub has not confirmed the owner (a private repository), and the login is compared. */
  readonly owner: { readonly id: number | null; readonly login: string };
  readonly repositories: Readonly<Record<string, ClaimRepositoryDto>>;
}

export interface ProjectRepositoryInput {
  readonly home: string;
  readonly slug: string;
  /** `repositories` of config.json, read under the lock: `repository accept` changes it from another process. */
  readonly readConfigured: () => Promise<Readonly<Record<string, string>> | undefined>;
  /** The claim's `repository` as sent, unjudged; undefined from an older console. */
  readonly offered: unknown;
  readonly lookup: GitHubRepositoryLookup;
  /** Told when the runner accepts a repository for the first time, or follows a rename. */
  readonly onAccepted: (repository: ClaimRepositoryDto, renamed: boolean) => void;
}

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const repositoryUrlOf = (fullName: string): string => `https://github.com/${fullName}.git`;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function loginOf(fullName: string): string {
  const parts = repoFullNameParts(fullName);
  if (parts === null) {
    throw new Error('not a repository name');
  }
  return parts.owner;
}

/** The GitHub owners of the addresses in config.json, lower case: the operator vouched for them by hand. */
function configuredOwnersOf(configured: Readonly<Record<string, string>>): ReadonlySet<string> {
  const owners = new Set<string>();
  for (const address of Object.values(configured)) {
    const url = URL.canParse(address) ? new URL(address) : null;
    const owner = url?.pathname.split('/')[1];
    if ((url?.hostname === 'github.com' || url?.hostname === 'www.github.com') && owner) {
      owners.add(owner.toLowerCase());
    }
  }
  return owners;
}

/** Whether this computer takes repositories of the owner: the remembered one, one config.json names, or a first use. */
function isOwnerAccepted(
  owner: { readonly id: number | null; readonly login: string },
  remembered: RepositoryPins['owner'] | undefined,
  configuredOwners: ReadonlySet<string>,
): boolean {
  const isConfigured = configuredOwners.has(owner.login.toLowerCase());
  if (remembered === undefined) {
    return isConfigured || configuredOwners.size === 0;
  }
  if (remembered.id !== null && owner.id !== null) {
    // The remembered login under another id was taken over, which config.json cannot have vouched for.
    return remembered.id === owner.id || (isConfigured && !sameName(remembered.login, owner.login));
  }
  return isConfigured || sameName(remembered.login, owner.login);
}

function isPins(value: unknown): value is RepositoryPins {
  if (!isRecord(value) || value['schema'] !== 1) {
    return false;
  }
  const { owner, repositories } = value;
  return (
    isRecord(owner) &&
    (owner['id'] === null || (Number.isSafeInteger(owner['id']) && (owner['id'] as number) > 0)) &&
    typeof owner['login'] === 'string' &&
    repoFullNameParts(`${owner['login']}/x`) !== null &&
    isRecord(repositories) &&
    Object.entries(repositories).every(([slug, pin]) => isValidSlug(slug) && isClaimRepository(pin))
  );
}

async function loadPins(home: string): Promise<RepositoryPins | null> {
  const path = join(home, REPOSITORY_PINS_FILE);
  if (!(await pathExists(path))) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readPrivateFile(path));
  } catch (error: unknown) {
    throw unreadable(error);
  }
  if (!isPins(parsed)) {
    throw unreadable();
  }
  return parsed;
}

/** Never pinned again on its own: a damaged file would otherwise make every repository a first use. */
const unreadable = (cause?: unknown): LaunchRefusal =>
  Object.assign(
    new LaunchRefusal(
      'repository-pins-unreadable',
      `${REPOSITORY_PINS_FILE} in the runner's home is damaged or readable by others; check it, then fix or remove it`,
    ),
    { cause },
  );

const acceptHint = (slug: string): string =>
  `accept it here with \`${RUNNER_BINARY} repository accept ${slug} <owner>/<name>\``;

const changed = (slug: string): LaunchRefusal =>
  new LaunchRefusal(
    'repository-changed',
    `the console names another repository for ${slug} than this computer accepted; if you expected it, ${acceptHint(slug)}`,
  );

/** What this computer takes now, for the admin to compare with what they are about to accept. */
export interface AcceptedRepositories {
  /** The project's own address without any credential in it; `null` before its first job. */
  readonly address: string | null;
  /** GitHub logins; empty while the first owner a job names is taken. */
  readonly owners: readonly string[];
}

export async function acceptedRepositoriesOf(home: string, slug: string): Promise<AcceptedRepositories> {
  const configured = (await loadRunnerConfig(home)).repositories ?? {};
  const pins = await loadPins(home);
  const pin = pins !== null && Object.hasOwn(pins.repositories, slug) ? pins.repositories[slug] : undefined;
  const address = Object.hasOwn(configured, slug)
    ? configured[slug]
    : pin === undefined
      ? undefined
      : repositoryUrlOf(pin.fullName);
  const owners = new Set(configuredOwnersOf(configured));
  if (pins !== null) {
    owners.add(pins.owner.login.toLowerCase());
  }
  return { address: address === undefined ? null : withoutCredential(address), owners: [...owners].sort() };
}

function withoutCredential(address: string): string {
  if (!URL.canParse(address)) {
    return address;
  }
  const url = new URL(address);
  url.username = '';
  url.password = '';
  return url.href;
}

/**
 * `repository accept` (#1612): the computer's admin takes the repository, and with it its GitHub owner, as if they had
 * written the address into config.json. The mirror goes, since it may hold another repository's history.
 */
export async function acceptRepository(home: string, slug: string, fullName: string): Promise<void> {
  await updateRunnerConfig(home, (config) => ({
    ...config,
    repositories: { ...config.repositories, [slug]: repositoryUrlOf(fullName) },
  }));
  await removeMirror(home, slug);
}

/** Per home, not per project: every project shares the file and the owner in it. */
const pinsLock = new KeyedLock();

export interface ProjectRepository {
  /** Where the project is fetched from. */
  readonly url: string;
  /** The console's repository, as accepted here; `null` when config.json names the address. */
  readonly accepted: ClaimRepositoryDto | null;
}

const configuredAt = (url: string): ProjectRepository => ({ url, accepted: null });
const acceptedAs = (accepted: ClaimRepositoryDto): ProjectRepository => ({
  url: repositoryUrlOf(accepted.fullName),
  accepted,
});

/** The repository to fetch the project from, or a refusal before anything is fetched. */
export async function projectRepositoryOf(input: ProjectRepositoryInput): Promise<ProjectRepository> {
  return await pinsLock.run(input.home, () => resolveRepository(input));
}

// Own properties only, here and below: a slug such as `constructor` must not resolve through the prototype.
const ownAddressOf = (configured: Readonly<Record<string, string>>, slug: string): string | undefined =>
  Object.hasOwn(configured, slug) ? configured[slug] : undefined;

async function resolveRepository(input: ProjectRepositoryInput): Promise<ProjectRepository> {
  const { home, slug, offered } = input;
  const address = ownAddressOf((await input.readConfigured()) ?? {}, slug);
  if (address !== undefined) {
    return configuredAt(address);
  }
  if (offered === undefined) {
    throw new LaunchRefusal(
      'repository-not-configured',
      `config.json has no repositories.${slug} and the console named none`,
    );
  }
  if (!isClaimRepository(offered)) {
    throw new LaunchRefusal('repository-not-configured', 'the console named no valid GitHub repository');
  }
  const pins = await loadPins(home);
  const pin = pins !== null && Object.hasOwn(pins.repositories, slug) ? pins.repositories[slug] : undefined;
  if (pin !== undefined) {
    if (pin.id !== offered.id) {
      throw changed(slug);
    }
    if (sameName(pin.fullName, offered.fullName)) {
      // The stored spelling: the mirror's origin is compared letter by letter.
      return acceptedAs(pin);
    }
  }

  const confirmed = await input.lookup(offered.id);
  // Read again: the lookup takes seconds, and what `repository accept` wrote meanwhile decides.
  const configured = (await input.readConfigured()) ?? {};
  const acceptedMeanwhile = ownAddressOf(configured, slug);
  if (acceptedMeanwhile !== undefined) {
    return configuredAt(acceptedMeanwhile);
  }
  if (confirmed !== null && !sameName(confirmed.fullName, offered.fullName)) {
    throw new LaunchRefusal(
      'repository-changed',
      `GitHub knows the repository of ${slug} by another name than the console does, so it was renamed or replaced; if you expected it, ${acceptHint(slug)}`,
    );
  }
  if (pin !== undefined && confirmed === null) {
    // A rename counts only when GitHub says so: the old name may belong to someone else by now.
    throw changed(slug);
  }
  const login = loginOf(offered.fullName);
  const ownerId = confirmed?.ownerId ?? null;
  if (!isOwnerAccepted({ id: ownerId, login }, pins?.owner, configuredOwnersOf(configured))) {
    throw new LaunchRefusal(
      'repository-owner-changed',
      `the repository of ${slug} belongs to another GitHub owner than the ones this computer accepted; if you expected it, ${acceptHint(slug)}`,
    );
  }

  const accepted: ClaimRepositoryDto = { id: offered.id, fullName: offered.fullName };
  if (pin !== undefined) {
    // The mirror still names the old address; the next fetch clones it again.
    await removeMirror(home, slug);
  }
  const isRememberedOwner =
    pins === null ||
    (ownerId !== null && pins.owner.id !== null
      ? pins.owner.id === ownerId
      : sameName(pins.owner.login, login));
  const next: RepositoryPins = {
    schema: 1,
    // An owner accepted through config.json never replaces the remembered one.
    owner: isRememberedOwner ? { id: ownerId ?? pins?.owner.id ?? null, login } : pins.owner,
    repositories: { ...pins?.repositories, [slug]: accepted },
  };
  await replacePrivateFile(join(home, REPOSITORY_PINS_FILE), `${JSON.stringify(next)}\n`, { replace: true });
  input.onAccepted(accepted, pin !== undefined);
  return acceptedAs(accepted);
}
