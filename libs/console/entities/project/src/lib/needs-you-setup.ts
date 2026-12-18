import { uncheckedUrl, type UncheckedUrl } from '@console/shared/utils';
import { isRecord } from '@shared/contracts';
import type { NeedsYouCounts } from './needs-you-counts';

// Apart from `needs-you-counts.ts` on purpose (#1423 S9b): a module ships whole in one chunk, and that one is in the
// shell's first download, while only the lazy Questions screen reads a setup.

/**
 * A project whose setup is unfinished (#1423 C3): where to finish it, as the server sent it. Unchecked here, so the
 * check stays out of the shell's first download (#1423 S9b), and held as an `UncheckedUrl` (#1519), so the screen that
 * links it can only read it through `safeGitHubUrl` (`pageOnOrigin`), never bind it as it came.
 */
export interface NeedsYouSetup {
  readonly url: UncheckedUrl | null;
}

/**
 * The projects of a `GET /api/v1/needs-you` body whose setup is unfinished (`projects[].setup`), by slug. Tolerant like
 * `needsYouRefsOf`; a setup URL that is not a string is `null`, the project still counts.
 */
export function needsYouSetupsOf(body: unknown): ReadonlyMap<string, NeedsYouSetup> {
  const projects: unknown = isRecord(body) ? body['projects'] : undefined;
  const setups = new Map<string, NeedsYouSetup>();
  if (!Array.isArray(projects)) {
    return setups;
  }
  for (const project of projects) {
    if (!isRecord(project) || project['setup'] !== true) {
      continue;
    }
    const slug = project['slug'];
    const url = project['setupUrl'];
    if (typeof slug === 'string' && slug !== '') {
      setups.set(slug, { url: typeof url === 'string' ? uncheckedUrl(url) : null });
    }
  }
  return setups;
}

/**
 * A project's unfinished setup from the shell's last Needs-you poll (#1423 C3), so an empty Questions screen never says
 * the team is at work while it is not set up; `null` once read and set up, `undefined` until the first poll succeeds.
 */
export function needsYouSetupOf(counts: NeedsYouCounts, slug: string): NeedsYouSetup | null | undefined {
  return counts.refreshedAt() === null ? undefined : (needsYouSetupsOf(counts.polled()).get(slug) ?? null);
}
