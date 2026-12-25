import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SYSTEM_MANAGED_SETTINGS_PATH, managedSettingsText } from '../backends/user';
import {
  assertHostManagedSettings,
  managedSettingsPlacesOf,
  type ManagedSettingsPlaces,
} from './host-managed-settings';

/**
 * The host's managed settings before a listed kind (#1567): every source the CLI reads is absent or exactly the
 * runner's. Specs build the places under a temp folder; none reads the machine's own managed folder.
 */

describe('managedSettingsPlacesOf', () => {
  it('names the folder the user backend installs into, and the profile preferences on macOS', () => {
    expect(managedSettingsPlacesOf('darwin')).toEqual({
      folder: '/Library/Application Support/ClaudeCode',
      preferences: '/Library/Managed Preferences',
    });
    expect(join(managedSettingsPlacesOf('darwin')?.folder ?? '', 'managed-settings.json')).toBe(
      SYSTEM_MANAGED_SETTINGS_PATH.darwin,
    );
  });

  it('names /etc/claude-code on Linux, the image’s folder too', () => {
    expect(managedSettingsPlacesOf('linux')).toEqual({ folder: '/etc/claude-code', preferences: null });
  });

  it('knows no places on another platform', () => {
    expect(managedSettingsPlacesOf('win32')).toBeNull();
  });
});

describe('assertHostManagedSettings', () => {
  let root: string;
  let places: ManagedSettingsPlaces;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'managed-'));
    places = { folder: join(root, 'ClaudeCode'), preferences: join(root, 'Managed Preferences') };
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const refusalOf = async (): Promise<{ reason: string; message: string }> => {
    try {
      await assertHostManagedSettings(places);
    } catch (error: unknown) {
      if (error instanceof Error && 'reason' in error && typeof error.reason === 'string') {
        return { reason: error.reason, message: error.message };
      }
      throw error;
    }
    throw new Error('expected a refusal');
  };

  it('admits a host with no managed source at all (the none backend)', async () => {
    await expect(assertHostManagedSettings(places)).resolves.toBeUndefined();
  });

  it('admits exactly the runner’s managed settings and an empty drop-in folder', async () => {
    await mkdir(join(places.folder, 'managed-settings.d'), { recursive: true });
    await writeFile(join(places.folder, 'managed-settings.json'), managedSettingsText());
    await mkdir(join(places.preferences ?? '', 'someone'), { recursive: true });
    await expect(assertHostManagedSettings(places)).resolves.toBeUndefined();
  });

  it('refuses managed settings that add anything to the runner’s', async () => {
    await mkdir(places.folder, { recursive: true });
    const widened = JSON.stringify(
      { ...JSON.parse(managedSettingsText()), permissions: { allow: ['Bash(curl:*)'] } },
      null,
      2,
    );
    await writeFile(join(places.folder, 'managed-settings.json'), `${widened}\n`);
    expect(await refusalOf()).toEqual({
      reason: 'managed-settings-refused',
      message: `${join(places.folder, 'managed-settings.json')} is not the runner's managed settings; the host's managed settings must be exactly the runner's, since they apply to every job`,
    });
  });

  it('refuses a linked managed settings file', async () => {
    await mkdir(places.folder, { recursive: true });
    await writeFile(join(root, 'elsewhere.json'), managedSettingsText());
    await symlink(join(root, 'elsewhere.json'), join(places.folder, 'managed-settings.json'));
    expect((await refusalOf()).message).toContain('is not a regular file');
  });

  it.each(['10-team.json', 'notes.txt', '.hidden.json'])(
    'refuses a drop-in folder holding %s',
    async (name) => {
      await mkdir(join(places.folder, 'managed-settings.d'), { recursive: true });
      await writeFile(join(places.folder, 'managed-settings.d', name), '{}');
      expect((await refusalOf()).message).toContain('managed-settings.d holds 1 entries');
    },
  );

  it('refuses a managed MCP file', async () => {
    await mkdir(places.folder, { recursive: true });
    await writeFile(join(places.folder, 'managed-mcp.json'), '{"mcpServers":{}}');
    expect((await refusalOf()).message).toContain('managed-mcp.json is present');
  });

  it('refuses a device-level configuration profile', async () => {
    await mkdir(places.preferences ?? '', { recursive: true });
    await writeFile(join(places.preferences ?? '', 'com.anthropic.claudecode.plist'), '');
    expect((await refusalOf()).message).toContain('com.anthropic.claudecode.plist is present');
  });

  it('refuses a per-user configuration profile of any user', async () => {
    await mkdir(join(places.preferences ?? '', '_tcjob'), { recursive: true });
    await writeFile(join(places.preferences ?? '', '_tcjob', 'com.anthropic.claudecode.plist'), '');
    expect((await refusalOf()).message).toContain(join('_tcjob', 'com.anthropic.claudecode.plist'));
  });

  it('refuses on a platform whose places are unknown', async () => {
    await expect(assertHostManagedSettings(null)).rejects.toMatchObject({
      reason: 'managed-settings-refused',
    });
  });
});
