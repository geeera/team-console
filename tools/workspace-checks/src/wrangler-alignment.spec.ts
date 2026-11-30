import { workspaceRoot } from '@nx/devkit';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/**
 * One wrangler, one workerd (#264, after #230): `wrangler dev` (Docker, `nx build`, the e2e stack's Miniflare),
 * the Worker tests run by `@cloudflare/vitest-plugin`, and the deploy workflow must not drift apart. #230 left the
 * test pool on a nested wrangler 4.124 and `deploy.yml` on 4.124 while the root moved to 4.130, and nothing noticed.
 * A wrangler bump therefore moves the root devDependency, the vitest plugin release that ships the same wrangler and
 * miniflare, and every `wranglerVersion` pin in one change.
 */

interface LockEntry {
  readonly version?: string;
}
interface Lockfile {
  readonly packages: Readonly<Record<string, LockEntry>>;
}
interface PackageJson {
  readonly devDependencies: Readonly<Record<string, string>>;
}
interface Step {
  readonly with?: Readonly<Record<string, unknown>>;
}
interface Workflow {
  readonly jobs?: Readonly<Record<string, { readonly steps?: readonly Step[] }>>;
}

const read = (path: string): string => readFileSync(join(workspaceRoot, path), 'utf8');
const lock = JSON.parse(read('package-lock.json')) as Lockfile;
const rootWrangler = (JSON.parse(read('package.json')) as PackageJson).devDependencies['wrangler'];

function lockedVersions(name: string): Map<string, string> {
  const suffix = `node_modules/${name}`;
  const versions = new Map<string, string>();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === suffix || path.endsWith(`/${suffix}`)) versions.set(path, entry.version ?? '<none>');
  }
  return versions;
}

function wranglerPins(): { readonly where: string; readonly version: string }[] {
  const dir = '.github/workflows';
  return readdirSync(join(workspaceRoot, dir))
    .filter((file) => /\.ya?ml$/.test(file))
    .flatMap((file) => {
      const workflow = parse(read(`${dir}/${file}`)) as Workflow;
      return Object.entries(workflow.jobs ?? {}).flatMap(([job, { steps }]) =>
        (steps ?? [])
          .map((step) => step.with?.['wranglerVersion'])
          .filter((pin) => pin !== undefined)
          .map((pin) => ({ where: `${file} › ${job}`, version: String(pin) })),
      );
    });
}

describe('wrangler alignment', () => {
  it('pins the root wrangler devDependency to an exact version', () => {
    expect(rootWrangler).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('locks exactly one wrangler, the root devDependency', () => {
    const versions = lockedVersions('wrangler');
    expect(versions.size).toBeGreaterThan(0);
    expect([...new Set(versions.values())]).toEqual([rootWrangler]);
  });

  it.each(['miniflare', 'workerd'])('locks one %s for wrangler and the Worker tests', (name) => {
    const versions = lockedVersions(name);
    expect(versions.size).toBeGreaterThan(0);
    expect(new Set(versions.values()).size, JSON.stringify(Object.fromEntries(versions))).toBe(1);
  });

  it('keeps the deprecated @cloudflare/vitest-pool-workers out of the tree', () => {
    expect([...lockedVersions('@cloudflare/vitest-pool-workers').keys()]).toEqual([]);
    expect(lockedVersions('@cloudflare/vitest-plugin').size).toBe(1);
  });

  it('deploys with the root wrangler in every workflow that pins one', () => {
    const pins = wranglerPins();
    expect(pins.map(({ where }) => where)).toContain('deploy.yml › deploy');
    expect(pins.filter(({ version }) => version !== rootWrangler)).toEqual([]);
  });
});
