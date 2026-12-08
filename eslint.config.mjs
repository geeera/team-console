import nx from '@nx/eslint-plugin';

/**
 * Feature-Sliced Design as Nx tags (ADR 0001, decision 2; architect note on #3).
 * Imports go strictly downward and a layer never imports its own layer, so
 * features never import features. `shared` is the only layer that may import itself.
 * A project whose tags match no constraint cannot import any project at all.
 */
export const layerConstraints = [
  {
    sourceTag: 'layer:app',
    onlyDependOnLibsWithTags: [
      'layer:pages',
      'layer:widgets',
      'layer:features',
      'layer:entities',
      'layer:shared',
    ],
  },
  {
    sourceTag: 'layer:pages',
    onlyDependOnLibsWithTags: ['layer:widgets', 'layer:features', 'layer:entities', 'layer:shared'],
  },
  {
    sourceTag: 'layer:widgets',
    onlyDependOnLibsWithTags: ['layer:features', 'layer:entities', 'layer:shared'],
  },
  { sourceTag: 'layer:features', onlyDependOnLibsWithTags: ['layer:entities', 'layer:shared'] },
  { sourceTag: 'layer:entities', onlyDependOnLibsWithTags: ['layer:shared'] },
  { sourceTag: 'layer:shared', onlyDependOnLibsWithTags: ['layer:shared'] },
];

export const scopeConstraints = [
  { sourceTag: 'scope:console', onlyDependOnLibsWithTags: ['scope:console', 'scope:shared'] },
  { sourceTag: 'scope:worker', onlyDependOnLibsWithTags: ['scope:worker', 'scope:shared'] },
  // The runner on the customer's host (ADR 0008 decision 1): shared contracts and redaction, never Worker code.
  { sourceTag: 'scope:runner', onlyDependOnLibsWithTags: ['scope:runner', 'scope:shared'] },
  { sourceTag: 'scope:shared', onlyDependOnLibsWithTags: ['scope:shared'] },
  // Tools may read the shared contracts (tc-design checks documents with `@shared/contracts`, #780).
  { sourceTag: 'scope:tooling', onlyDependOnLibsWithTags: ['scope:tooling', 'scope:shared'] },
];

/**
 * The design renderer (#780 S3) runs in a sandboxed frame with the kit alone: it may import shared code and nothing
 * of the console's entities, features, widgets or pages, so app data and stores can never reach the frame. On top of
 * its `layer:app` row: a project must satisfy every constraint whose tag it carries.
 */
export const sandboxConstraints = [
  { sourceTag: 'boundary:sandboxed-renderer', onlyDependOnLibsWithTags: ['layer:shared'] },
];

export const moduleBoundaries = {
  enforceBuildableLibDependency: true,
  // Only workspace-root files, which the rule would otherwise treat as an external package:
  // per-project ESLint configs extend the root one, and the app reads its version from package.json.
  allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$', '^.*/package\\.json$'],
  depConstraints: [...layerConstraints, ...scopeConstraints, ...sandboxConstraints],
};

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: [
      '**/dist',
      '**/out-tsc',
      '**/coverage',
      '**/.nx',
      '**/vitest.config.*.timestamp*',
      'docs/design/**',
      // wrangler dev writes minified bundler output here on every run
      '**/.wrangler/**',
    ],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs', '**/*.mts', '**/*.cts'],
    rules: {
      '@nx/enforce-module-boundaries': ['error', moduleBoundaries],
    },
  },
  {
    // #4: no hard-coded user-facing text in Angular templates (.html files and inline templates). The rule only acts
    // on template nodes, so it is on for every file a project lints; tools/eslint-rules/rules/no-hardcoded-text.ts.
    rules: {
      '@nx/workspace-no-hardcoded-text': 'error',
    },
  },
  {
    // Specs render fixture copy on purpose (stories go through the catalogue like the app does).
    files: ['**/*.spec.ts/**'],
    rules: {
      '@nx/workspace-no-hardcoded-text': 'off',
    },
  },
];
