# Paper Desk fonts

The console serves Source Serif 4, Source Sans 3 and Source Code Pro itself (#375). `generate.mjs` builds all of it
from the `@fontsource` packages, which are exact-pinned devDependencies:

- the `@font-face` rules between the `fonts:start` / `fonts:end` markers in `libs/console/shared/ui/src/styles/base.css`;
- the `*.woff2` files in `apps/console/public/fonts/`, copied unmodified;
- `apps/console/public/fonts/OFL.txt`.

```sh
node tools/fonts/generate.mjs           # write
node tools/fonts/generate.mjs --check   # report drift, exit 1
```

`workspace-checks` runs `--check`, so a hand edit or a version bump without regeneration fails CI.

To bump the version, install the three packages at the same one and regenerate:

```sh
npm install -D -E @fontsource/source-serif-4@<v> @fontsource/source-sans-3@<v> @fontsource/source-code-pro@<v>
node tools/fonts/generate.mjs
```

To add a weight, family or subset, edit `FAMILIES` / `SUBSETS` in the script. Italics are not shipped: no token uses one.
