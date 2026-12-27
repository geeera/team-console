import { isClaimRepositoryName } from './job';
import { isValidSlug } from './project-slug';
import { LINUX_PODMAN_SOCKET, LINUX_RUNNER_CONTAINER, LINUX_RUNNER_USER } from './runner-linux';
import { RUNNER_BINARY } from './runner';
import { RUNNER_INSTALLED_LAUNCHER } from './runner-release';

/** Where the runner image keeps the bundle its entrypoint starts (`apps/runner/Dockerfile`). */
const RUNNER_BUNDLE_IN_IMAGE = `/opt/${RUNNER_BINARY}/${RUNNER_BINARY}.mjs`;

/**
 * What a computer's admin runs to accept a project's repository (#1612): the owner is accepted with it. It names the
 * repository, so the admin sees what they accept. `null` when a part could carry a shell metacharacter.
 */
export function acceptRepositoryCommandOf(
  platform: 'mac' | 'linux',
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
