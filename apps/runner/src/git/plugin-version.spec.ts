import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertPluginAtLeast, PLUGIN_MANIFEST } from './plugin-version';

/**
 * A kind's `minPlugin` (#1567): the clone's vendored plugin, as `MANIFEST.json` records it, must be that release or
 * later; anything unreadable is a refusal. No kind sets a minimum yet, so this is the mechanism alone.
 */

describe('assertPluginAtLeast', () => {
  let clone: string;

  beforeEach(async () => {
    clone = await mkdtemp(join(tmpdir(), 'clone-'));
    await mkdir(join(clone, '.claude', 'product-team'), { recursive: true });
  });

  afterEach(async () => {
    await rm(clone, { recursive: true, force: true });
  });

  const writeManifest = async (manifest: unknown): Promise<void> => {
    await writeFile(
      join(clone, PLUGIN_MANIFEST),
      typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
    );
  };

  const refusalOf = async (minimum: string): Promise<{ reason: string; message: string }> => {
    try {
      await assertPluginAtLeast(clone, minimum);
    } catch (error: unknown) {
      if (error instanceof Error && 'reason' in error && typeof error.reason === 'string') {
        return { reason: error.reason, message: error.message };
      }
      throw error;
    }
    throw new Error('expected a refusal');
  };

  it('reads the version vendor records', () => {
    expect(PLUGIN_MANIFEST).toBe('.claude/product-team/MANIFEST.json');
  });

  it.each([
    ['0.14.0', '0.14.0'],
    ['0.14.1', '0.14.0'],
    ['0.100.0', '0.14.0'],
    ['1.0.0', '0.14.0'],
    ['0.14.0', '0.14.0-pre.1'],
  ])('admits plugin %s for a minimum of %s', async (version, minimum) => {
    await writeManifest({ version, commit: 'abc', files: {} });
    await expect(assertPluginAtLeast(clone, minimum)).resolves.toBe(version);
  });

  it.each([
    ['0.13.0', '0.14.0'],
    ['0.9.0', '0.14.0'],
    ['0.14.0-pre.2', '0.14.0'],
  ])('refuses plugin %s for a minimum of %s, naming both', async (version, minimum) => {
    await writeManifest({ version, commit: 'abc', files: {} });
    expect(await refusalOf(minimum)).toEqual({
      reason: 'plugin-too-old',
      message: `the clone's plugin is ${version}; this kind needs the product-team plugin ${minimum} or later, the release its command list names`,
    });
  });

  it.each<[string, unknown]>([
    ['no version', { commit: 'abc' }],
    ['a version that is not SemVer', { version: 'stable' }],
    ['a version that is not a string', { version: 14 }],
    ['an array', []],
  ])('refuses a manifest with %s, quoting nothing it holds', async (_label, manifest) => {
    await writeManifest(manifest);
    const refusal = await refusalOf('0.14.0');
    expect(refusal.reason).toBe('plugin-too-old');
    expect(refusal.message).toContain('MANIFEST.json names no version');
  });

  it('refuses a manifest that is not JSON', async () => {
    await writeManifest('not json');
    expect((await refusalOf('0.14.0')).message).toContain('is not JSON');
  });

  it('refuses a missing manifest', async () => {
    expect((await refusalOf('0.14.0')).message).toContain('could not be read');
  });

  it('refuses a linked manifest', async () => {
    await writeFile(join(clone, 'elsewhere.json'), JSON.stringify({ version: '9.9.9' }));
    await symlink(join(clone, 'elsewhere.json'), join(clone, PLUGIN_MANIFEST));
    expect((await refusalOf('0.14.0')).message).toContain('could not be read');
  });

  it('refuses a manifest past its size limit', async () => {
    await writeManifest(JSON.stringify({ version: '1.0.0', pad: 'x'.repeat(1024 * 1024) }));
    expect((await refusalOf('0.14.0')).message).toContain('is not a plain manifest');
  });
});
