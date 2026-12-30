import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TeamEffort } from '@shared/contracts';
import {
  MANAGED_SETTINGS,
  jobSettingsOf,
  managedSettingsPathOf,
  writeManagedSettings,
} from './managed-settings';

/** Threat model C3 cross-job row (a), the hook refusal (ADR 0008 decision 8). */

describe('managed settings', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'tcr-settings-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('turns every hook off', async () => {
    const path = await writeManagedSettings(home);
    expect(path).toBe(managedSettingsPathOf(home));
    const written: unknown = JSON.parse(await readFile(path, 'utf8'));
    expect(written).toEqual(MANAGED_SETTINGS);
    expect(written).toMatchObject({ disableAllHooks: true });
  });

  it('is written read-only: no write bit for anyone', async () => {
    const path = await writeManagedSettings(home);
    expect((await stat(path)).mode & 0o777).toBe(0o444);
    await expect(writeFile(path, '{"disableAllHooks": false}')).rejects.toMatchObject({ code: 'EACCES' });
  });

  it('never writes over a file that is there already, nor through a link', async () => {
    await writeFile(join(home, 'target'), 'kept');
    await symlink(join(home, 'target'), managedSettingsPathOf(home));
    await expect(writeManagedSettings(home)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(join(home, 'target'), 'utf8')).toBe('kept');
  });

  it('adds the role’s effort and, with caching off, DISABLE_PROMPT_CACHING (ADR 0009 d.5, d.6)', async () => {
    const path = await writeManagedSettings(home, { effort: 'low', promptCaching: false });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      disableAllHooks: true,
      env: { DISABLE_AUTOUPDATER: '1', DISABLE_PROMPT_CACHING: '1' },
      effortLevel: 'low',
    });
    expect(jobSettingsOf({ effort: 'high', promptCaching: true })).toEqual({
      ...MANAGED_SETTINGS,
      effortLevel: 'high',
    });
  });

  it('writes the effort only from the enum, whatever string reached it', () => {
    const forged = { effort: 'high", "disableAllHooks": false' as TeamEffort, promptCaching: true };
    expect(jobSettingsOf(forged)).toEqual(MANAGED_SETTINGS);
  });
});
