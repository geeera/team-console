import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface TsconfigBaseShape {
  compilerOptions: {
    paths: Record<string, [string, ...string[]]>;
  };
}

/**
 * Narrows the parsed JSON to the one shape `workspaceAliasesOf` reads, instead of trusting an unchecked
 * cast (REVIEW nit on #1502): a `tsconfig.base.json` that loses its `paths` map would otherwise fail deep
 * inside `Object.entries`, far from the actual cause.
 */
function isTsconfigBaseShape(value: unknown): value is TsconfigBaseShape {
  if (typeof value !== 'object' || value === null) return false;
  const { compilerOptions } = value as { compilerOptions?: unknown };
  if (typeof compilerOptions !== 'object' || compilerOptions === null) return false;
  const { paths } = compilerOptions as { paths?: unknown };
  if (typeof paths !== 'object' || paths === null) return false;
  return Object.values(paths).every(
    (targets) =>
      Array.isArray(targets) && targets.length > 0 && targets.every((target) => typeof target === 'string'),
  );
}

/**
 * Reads `tsconfig.base.json` under `workspaceRoot` and builds the Vite string aliases `workspaceAliases()`
 * hands to `viteFinal`, longest key first. Vite (`@rollup/plugin-alias`) matches a string alias when the
 * import equals it or starts with it plus `/`, first match wins — so `@console/shared/ui` would otherwise
 * shadow the longer, more specific `@console/shared/ui/testing` (#1505).
 */
export function workspaceAliasesOf(workspaceRoot: string): Record<string, string> {
  const raw: unknown = JSON.parse(readFileSync(resolve(workspaceRoot, 'tsconfig.base.json'), 'utf8'));
  if (!isTsconfigBaseShape(raw)) {
    throw new Error(
      'tsconfig.base.json: expected compilerOptions.paths to be a map of non-empty string arrays',
    );
  }
  return Object.fromEntries(
    Object.entries(raw.compilerOptions.paths)
      .sort(([a], [b]) => b.length - a.length)
      .map(([name, [target]]) => [name, resolve(workspaceRoot, target)]),
  );
}
