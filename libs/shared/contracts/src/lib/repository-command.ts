import { isClaimRepositoryName } from './job';
import { isValidSlug } from './project-slug';
import { LINUX_PODMAN_SOCKET, LINUX_RUNNER_CONTAINER, LINUX_RUNNER_USER } from './runner-linux';
import { RUNNER_BINARY, type RunnerIsolation } from './runner';
import { RUNNER_INSTALLED_LAUNCHER } from './runner-release';

/** Where the runner image keeps the bundle its entrypoint starts (`apps/runner/Dockerfile`). */
const RUNNER_BUNDLE_IN_IMAGE = `/opt/${RUNNER_BINARY}/${RUNNER_BINARY}.mjs`;

/** The system of a runner's computer, as the commands for it differ: a Mac (`user`) or Linux (`container`). */
export const RUNNER_PLATFORMS = ['mac', 'linux'] as const;
export type RunnerPlatform = (typeof RUNNER_PLATFORMS)[number];
export const isRunnerPlatform = (value: unknown): value is RunnerPlatform =>
  (RUNNER_PLATFORMS as readonly unknown[]).includes(value);

/**
 * By the backend first, since the commands target it, then by the OS a runner without one reported. `null` where there
 * is no computer of the owner's (GitHub Actions) or the OS says neither.
 */
export function knownRunnerPlatformOf(isolation: RunnerIsolation, os: string | null): RunnerPlatform | null {
  switch (isolation) {
    case 'user':
      return 'mac';
    case 'container':
      return 'linux';
    case 'actions-ephemeral':
      return null;
    case 'none':
      return os === 'darwin' ? 'mac' : os === 'linux' ? 'linux' : null;
  }
}

/**
 * What a computer's admin runs to accept a project's repository (#1612): the owner is accepted with it. It names the
 * repository, so the admin sees what they accept. `null` when a part could carry a shell metacharacter.
 */
export function acceptRepositoryCommandOf(
  platform: RunnerPlatform,
  projectSlug: string,
  fullName: string,
): string | null {
  if (!isValidSlug(projectSlug) || !isClaimRepositoryName(fullName)) {
    return null;
  }
  const runner =
    platform === 'mac'
      ? `sudo ${RUNNER_INSTALLED_LAUNCHER}`
      : `sudo -u ${LINUX_RUNNER_USER} -H podman --remote --url=unix://${LINUX_PODMAN_SOCKET} exec -it ${LINUX_RUNNER_CONTAINER} node ${RUNNER_BUNDLE_IN_IMAGE}`;
  return `${runner} repository accept ${projectSlug} ${fullName}`;
}
