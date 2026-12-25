import { lstat, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SYSTEM_MANAGED_SETTINGS_PATH, managedSettingsText } from '../backends/user';
import { LaunchRefusal } from '../jobs/refusal';

/**
 * The host's managed settings, judged before a kind with a command list starts (#1567). The CLI adds every managed
 * source to the session and a managed rule outranks the launch's own, so a list holds only while those sources carry
 * the runner's `MANAGED_SETTINGS` and nothing else. Each source may be absent (the `none` backend installs nothing);
 * one that is present and differs, or cannot be read, refuses the launch.
 *
 * The sources, as the CLI reads them (its 2.1.32x code, the release the floor names): the managed folder
 * (`/Library/Application Support/ClaudeCode` on macOS, `/etc/claude-code` on Linux) with `managed-settings.json`, the
 * drop-in folder `managed-settings.d/` and `managed-mcp.json`; on macOS also the configuration profile's preferences,
 * `/Library/Managed Preferences/com.anthropic.claudecode.plist` and `/Library/Managed Preferences/<user>/…` for each
 * user. Server-managed settings come from the account, not the host, and are not judged here.
 */

export const MANAGED_SETTINGS_DROP_IN = 'managed-settings.d';
export const MANAGED_MCP_FILE = 'managed-mcp.json';
export const MANAGED_PREFERENCES_FILE = 'com.anthropic.claudecode.plist';

export interface ManagedSettingsPlaces {
  /** The CLI's managed folder. */
  readonly folder: string;
  /** The configuration-profile preferences folder (macOS); `null` where the CLI reads none. */
  readonly preferences: string | null;
}

/** Where the CLI reads managed settings on this platform; `null` on one the runner does not run jobs on. */
export function managedSettingsPlacesOf(platform: NodeJS.Platform): ManagedSettingsPlaces | null {
  switch (platform) {
    case 'darwin':
      return {
        folder: dirname(SYSTEM_MANAGED_SETTINGS_PATH.darwin),
        preferences: '/Library/Managed Preferences',
      };
    case 'linux':
      return { folder: dirname(SYSTEM_MANAGED_SETTINGS_PATH.linux), preferences: null };
    default:
      return null;
  }
}

const isAbsent = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

const refuse = (detail: string): LaunchRefusal =>
  new LaunchRefusal(
    'managed-settings-refused',
    `${detail}; the host's managed settings must be exactly the runner's, since they apply to every job`,
  );

/** `lstat`, or `null` when nothing is there; anything else unreadable is a refusal. */
async function statOrNull(path: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path);
  } catch (error: unknown) {
    if (isAbsent(error)) {
      return null;
    }
    throw refuse(`${path} could not be inspected`);
  }
}

async function assertAbsent(path: string): Promise<void> {
  if ((await statOrNull(path)) !== null) {
    throw refuse(`${path} is present`);
  }
}

async function entriesOf(dir: string): Promise<readonly string[]> {
  try {
    return await readdir(dir);
  } catch (error: unknown) {
    if (isAbsent(error)) {
      return [];
    }
    throw refuse(`${dir} could not be listed`);
  }
}

async function assertRunnerSettingsFile(path: string): Promise<void> {
  const stats = await statOrNull(path);
  if (stats === null) {
    return;
  }
  if (!stats.isFile()) {
    throw refuse(`${path} is not a regular file`);
  }
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw refuse(`${path} could not be read`);
  }
  if (text !== managedSettingsText()) {
    throw refuse(`${path} is not the runner's managed settings`);
  }
}

/** Refuses unless every managed source in `places` is absent or exactly the runner's. */
export async function assertHostManagedSettings(places: ManagedSettingsPlaces | null): Promise<void> {
  if (places === null) {
    throw refuse('the runner does not know where the CLI reads managed settings on this platform');
  }
  await assertRunnerSettingsFile(join(places.folder, 'managed-settings.json'));
  // Any entry at all, not only the `*.json` the CLI reads today: the runner installs nothing there.
  const dropIns = await entriesOf(join(places.folder, MANAGED_SETTINGS_DROP_IN));
  if (dropIns.length > 0) {
    throw refuse(`${join(places.folder, MANAGED_SETTINGS_DROP_IN)} holds ${String(dropIns.length)} entries`);
  }
  await assertAbsent(join(places.folder, MANAGED_MCP_FILE));
  if (places.preferences !== null) {
    await assertAbsent(join(places.preferences, MANAGED_PREFERENCES_FILE));
    for (const entry of await entriesOf(places.preferences)) {
      const stats = await statOrNull(join(places.preferences, entry));
      if (stats?.isDirectory() === true) {
        await assertAbsent(join(places.preferences, entry, MANAGED_PREFERENCES_FILE));
      }
    }
  }
}
