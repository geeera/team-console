# Dependency notes

Notes on `package.json` entries whose version is pinned (or overridden) for a reason that
isn't obvious from the number alone. Keep each note next to the `overrides`/`devDependencies`
entry it explains and update it when the underlying condition changes.

## Storybook peer-dependency overrides (`@angular-devkit/build-angular`, `@angular/platform-browser-dynamic`)

`package.json`'s `overrides` pins:

```json
"@angular-devkit/build-angular": "22.2.5",
"@angular/platform-browser-dynamic": "22.2.4"
```

**Why they exist:** `@storybook/angular` (via `@analogjs/storybook-angular`) lists both packages as
required peer dependencies, not optional ones. Without the override, `npm ci` resolves whatever
version satisfies the peer range, which can drift from the Angular version the rest of the repo
uses (`22.2.4`/`22.2.5`) and break the Storybook build.

**Condition to remove them:** drop both override entries once a released version of
`@storybook/angular` (or `@analogjs/storybook-angular`) marks `@angular-devkit/build-angular` and
`@angular/platform-browser-dynamic` as optional peers, or stops requiring them outright. Checked
against `@storybook/angular` `10.6.7` (latest) and `11.0.0-beta.2` (next) on 2026-11-12 — both
still require them. Re-check with each new Storybook release; see geeera/team-console#524 for the
history.

## `vite` under `@angular/build` (`overrides["@angular/build"].vite`)

`@angular/build` `22.2.x` pins `vite` to an exact version (`8.3.5`) that has a critical remote code
execution advisory in its dev server (GHSA-p4f5-76q4-ffq7, first fixed in `8.3.7`, #1460). The override
points it at the root `vite`.

**Condition to remove it:** drop the entry once the repo is on an `@angular/build` release whose own
`vite` pin is `>= 8.3.7`.

## `minimatch` under `eslint`, `typescript-eslint`, `nx` and `@nx/devkit`

`package.json`'s `overrides` pins `"minimatch": "11.0.18"` inside the `eslint`, `typescript-eslint`,
`nx` and `@nx/devkit` scopes.

**Why they exist:** `minimatch` `>=11.0.6 <=11.0.9` has a cache-key weighting bypass in its shared
matcher cache (GHSA-3924-r96c-gp9w, low, first fixed in `11.0.10`, #1503). `nx` and `@nx/devkit`
`24.1.1` each pin `minimatch` to exactly `11.0.8` (their own `node_modules` copy); `eslint` `10.15.0`
and `typescript-eslint` `8.73.0` allow `^11.0.5`, which a prior lockfile had already resolved down to
`11.0.9` before `11.0.10` existed. Scoping the override to these four consumers (rather than a bare
top-level `minimatch` key) keeps `fork-ts-checker-webpack-plugin`'s own `minimatch@3.1.5` — a major
version apart, outside the advisory's range, and on an API `11.x` dropped — untouched. `11.x` keeps
the `minimatch.match()` API `nx` 24 calls, so no `makeRe` compat patch (#1452, removed by #1497) is
needed this time.

**Condition to remove them:** drop all four entries once every one of `eslint`, `typescript-eslint`,
`nx` and `@nx/devkit` pins its own `minimatch` at `>= 11.0.10` by itself.
