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

## `ws` under `miniflare` (`overrides.miniflare.ws`)

`miniflare` pins `ws` to exactly `8.23.1`, which can be driven out of memory by fragmented messages
(GHSA-rx28-c24h-x234, high, first fixed in `8.23.2`) and blocked by crafted frames or an oversized compressed
message (GHSA-25qv-j4h4-x525, GHSA-8862-65x6-997w, high, first fixed in `8.23.4`). Every `miniflare` release up to
`5.20261217.1` still carries that pin, so the override names the fixed version; the other consumers (`storybook`,
`webpack-dev-server`) share the one copy.

**Condition to remove it:** drop the entry once the repo is on a `miniflare` whose own `ws` pin is
`>= 8.23.4`.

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

## `css-select` and `htmlparser2` under `renderkid`

`package.json`'s `overrides` pins `"css-select": "7.0.0"` and `"htmlparser2": "12.0.0"` inside the
`renderkid` scope (`@storybook/angular` → `@storybook/builder-webpack5` → `html-webpack-plugin` →
`pretty-error` → `renderkid`).

**Why they exist:** `renderkid` `3.0.0` (the latest) asks for `css-select` 4 and `htmlparser2` 6, which bring
`domutils` `2.8.0`. Every `domutils` up to `4.0.2` has two high advisories (GHSA-42h4-gpjh-8xhf,
GHSA-67qx-9g9r-35qr, first fixed in `4.1.0`, #1550), with no fix on the 2.x or 3.x lines. Overriding
`domutils` alone breaks `renderkid`: `css-select` 4 calls `domutils.isTag`, which 4.x no longer exports. So
the two parents move together, to the versions `beasties` already resolves at the root.

**Condition to remove them:** drop both entries once `renderkid` asks for a `css-select` and `htmlparser2` that
use `domutils` `>= 4.1.0`, or once nothing in the lockfile pulls `renderkid` in.

## `html-minifier-terser` under `html-webpack-plugin` (`tools/html-minifier-passthrough`)

`package.json` points the dev dependency `html-minifier-terser` at `file:tools/html-minifier-passthrough`, and
`overrides["html-webpack-plugin"]` points the plugin's own dependency at it (`$html-minifier-terser`: npm resolves a
nested `file:` path against the parent package, so it has to go through a direct dependency).

**Why it exists:** every `html-minifier-terser` up to `8.0.0` (the latest) has eight advisories, two of them high
(GHSA-fqqw-8w82-9whr, GHSA-8hjf-fpv2-qp3w, #1729), with no fixed version. `html-webpack-plugin` `5.6.8` (the latest)
still asks for it, and so does Storybook's webpack builder in `10.x`, `11.1.2` and `11.2.0-alpha.1`, through
`@storybook/angular`. This workspace never runs that builder: `@analogjs/storybook-angular` builds with Vite.

**Why not another package:** `html-minifier-next` has the same advisories and is deprecated. `html-minifier` `5.6.4`
is fixed, but exports ES modules only, so the plugin's `require()` of it fails, and it brings `svgo` with a vulnerable
`domutils` (#1550). The local module returns the HTML unchanged, and nothing third-party comes in. Both Dockerfiles
copy its folder before `npm ci`; without it npm leaves a dangling link and the root image's tree check fails.

**If the webpack builder ever builds Storybook:** it asks the plugin to minify, and this module does not, so the page
is then **not minified**. The build still works; the page is only larger.

**Condition to remove it:** delete the folder, its `COPY` lines and `ci.yml` path, its spec, the dev dependency and the
override once `html-webpack-plugin` no longer asks for `html-minifier-terser` or asks for a fixed version, or once
nothing in the lockfile pulls the plugin in.

## Minimum release age (7 days)

Owner decision (geeera/team-console#1511, 2026-12-18), prompted by #1509 (#1503): minimatch `11.0.18` was
pinned the same day it was published. Its provenance checked out, but a release's first days are the
window a supply-chain attacker has the least to lose from — the fewer eyes have looked at it, the better
the odds a malicious version ships before anyone notices. The rule below applies the same caution to every
future bump, automated or manual.

### Dependabot (`cooldown`)

Both blocks in `.github/dependabot.yml` carry:

| Ecosystem | `cooldown` |
|---|---|
| `github-actions` | `default-days: 7` |
| `docker` | `default-days: 7` |

`cooldown` only delays **version** updates; Dependabot's **security** updates are never delayed by it and
keep going out immediately. `semver-major-days`, `semver-minor-days` and `semver-patch-days` give a longer
window for a riskier jump, but GitHub does not support them for the `github-actions` or `docker`
ecosystems — only `default-days` applies there, so setting them would be silently ignored (and might read
as a guarantee that isn't enforced). Without any `cooldown` key, Dependabot's own implicit default is 3
days, which is why both blocks set `default-days` explicitly rather than relying on it.
When an `npm` ecosystem block is added (#44), it must carry both `default-days: 7` and
`semver-major-days: 14` — the one ecosystem here where GitHub does honour the semver-scoped keys — so a
major bump gets the longer look a breaking change deserves.

### Manual bumps (agents and humans)

A manual version bump — an agent editing `package.json`/`package-lock.json`, or a person doing the same —
must pick a version published at least 7 days ago. Check with:

```
npm view <pkg> time --json
```

and compare the chosen version's timestamp to "now". A version younger than 7 days is not a valid pick
unless the exception below applies.

**Advisory exception:** a bump that fixes a published security advisory (the one the `dependency-audit`
gate or `npm audit` reports) may take the first patched version even if it is younger than 7 days, but only
when:

- a SECURITY reviewer verifies its provenance (e.g. `npm audit signatures`, a published attestation, or the
  maintainer's own signed release), and
- the PR records the version's exact publish date/age (from `npm view <pkg> time --json`) next to the
  justification, so the exception is visible in review rather than assumed.

This does not change `tools/ci/audit-gate.mjs`: the gate still judges `npm audit` advisories and the
allowlist exactly as before. The age rule is a human/agent discipline on top of it, not a new CI check.

The same rule belongs in the product-team plugin's own dev/SECURITY agent guidance, so an agent launched
from the plugin (not just this repo's `CLAUDE.md`) picks it up too — that change ships separately in the
plugin repository, not in this PR.

### Native npm setting — not adopted yet

npm ships a rolling `min-release-age` setting (days) from npm 11.10 onward. This repo pins npm 10.9.9
(`package.json#packageManager`, `engines.npm": ">=10.9.0 <11"`), and npm 10.9.9 has no rolling-window
setting — only an absolute-date `before` field, which drifts stale the moment it's written and can't stand
in for "always at least 7 days old". Adding either to `.npmrc` now would do nothing (10.9.9) or need
constant upkeep (`before`), so neither is adopted.

Revisit this once the repo moves to npm ≥ 11.10. At that point, note the effect on `npm ci`: with an
unchanged lockfile `npm ci` reads no age data and is unaffected, but `npm install`/an update that would
otherwise bump a package is refused for any version inside the window — including an advisory fix, which
would then need an explicit override to land. That interaction should be checked against the advisory
exception above before `min-release-age` is turned on.
