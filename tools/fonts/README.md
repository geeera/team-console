# Console fonts

The console serves IBM Plex Sans (400 and 600, ADR 0017) and Source Code Pro (400) itself (#375, #1649). `generate.mjs` builds all of it
from the `@fontsource` packages, which are exact-pinned devDependencies:

- the `@font-face` rules between the `fonts:start` / `fonts:end` markers in `libs/console/shared/ui/src/styles/base.css`;
- the `*.woff2` files in `apps/console/public/fonts/`, copied unmodified;
- `apps/console/public/fonts/OFL.txt`.

```sh
node tools/fonts/generate.mjs           # write
node tools/fonts/generate.mjs --check   # report drift, exit 1
```

`workspace-checks` runs `--check`, so a hand edit or a version bump without regeneration fails CI.

To bump a version, install the package at an exact version published at least 7 days ago (`docs/dependency-notes.md`)
and regenerate:

```sh
npm install -D -E @fontsource/ibm-plex-sans@<v> @fontsource/source-code-pro@<v>
node tools/fonts/generate.mjs
```

To add a weight, family or subset, edit `FAMILIES` / `SUBSETS` in the script. Italics are not shipped: no token uses one,
and neither is a 700: `--fw-bold` is 600, so nothing asks for a weight the browser would have to fake.

The package is `@fontsource/ibm-plex-sans`, not IBM's own `@ibm/plex-sans`: that one runs a telemetry script on every
install. Neither `@fontsource` package has an install script. Plex's subsets leave some symbols out (→, ↗, ↩, ≈, ≤, ≥,
⋮, ⋯, ⌘, ✓, the non-breaking hyphen U+2011); the system face of `--font-body` draws them. `libs/console/shared/ui/src/styles/font-coverage.spec.ts`
reads the shipped files and pins that list, and checks every letter of the seven interface languages, № and ₽.
