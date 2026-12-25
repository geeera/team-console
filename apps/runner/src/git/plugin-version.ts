import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { compareRunnerVersions } from '@shared/contracts';
import { LaunchRefusal } from '../jobs/refusal';
import { PLUGIN_PATH_IN_REPO } from './workspace';

/**
 * A kind's `minPlugin` (#1567): its command list names the plugin's scripts as one release spells them, so the job
 * starts only when the clone's vendored plugin is that release or later. The version is the one `vendor` records in
 * `.claude/product-team/MANIFEST.json`; a manifest that is missing, linked, oversized or without a SemVer version is a
 * refusal, never a pass.
 */

export const PLUGIN_MANIFEST = join(PLUGIN_PATH_IN_REPO, 'MANIFEST.json');
const MANIFEST_MAX_BYTES = 1024 * 1024;

const refuse = (detail: string, minimum: string): LaunchRefusal =>
  new LaunchRefusal(
    'plugin-too-old',
    `${detail}; this kind needs the product-team plugin ${minimum} or later, the release its command list names`,
  );

async function readManifest(path: string, minimum: string): Promise<string> {
  let handle: FileHandle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw refuse(`${PLUGIN_MANIFEST} could not be read`, minimum);
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MANIFEST_MAX_BYTES) {
      throw refuse(`${PLUGIN_MANIFEST} is not a plain manifest`, minimum);
    }
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

/** The clone's plugin version, or a refusal when it cannot be read or is older than `minimum`. */
export async function assertPluginAtLeast(clone: string, minimum: string): Promise<string> {
  const text = await readManifest(join(clone, PLUGIN_MANIFEST), minimum);
  let version: unknown;
  try {
    const manifest: unknown = JSON.parse(text);
    version =
      typeof manifest === 'object' && manifest !== null
        ? (manifest as Record<string, unknown>)['version']
        : null;
  } catch {
    throw refuse(`${PLUGIN_MANIFEST} is not JSON`, minimum);
  }
  const order = typeof version === 'string' ? compareRunnerVersions(version, minimum) : null;
  if (typeof version !== 'string' || order === null) {
    throw refuse(`${PLUGIN_MANIFEST} names no version`, minimum);
  }
  if (order < 0) {
    throw refuse(`the clone's plugin is ${version}`, minimum);
  }
  return version;
}
