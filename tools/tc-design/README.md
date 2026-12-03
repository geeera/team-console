# tc-design

Checks `tc-design/v1` design documents (#780 «Живые блоки»): the designer agent's
`docs/design/<N-slug>/<round>/design.json`. The schema, the component registry (`DESIGN_COMPONENTS`) and the one check
(`checkDesignDoc` / `parseDesignDoc`) live in `@shared/contracts`; this tool only finds files and reports.

```
npx nx build tc-design                      # dist/tools/tc-design/tc-design.mjs, one dependency-free file
node dist/tools/tc-design/tc-design.mjs check 'docs/design/**/design.json'
```

- Arguments are paths or globs (quote a glob; the tool expands it). A glob that matches nothing passes; a named path
  that does not exist is a usage error.
- Exit 0: every document is valid. 1: at least one is not (one line per file: code, path, detail). 2: usage error.
- A file over 512 KB is refused before it is read; then JSON, then the document, which passes whole or fails with one
  reason.
- The `lint` target runs the check over `docs/design/**/design.json` and the golden fixtures in
  `libs/shared/contracts/fixtures/design/`, so CI fails on an invalid design in a PR.
- `tokens.spec.ts` keeps the contract in step with the kit: `DESIGN_TOKENS` spacing and radii both ways, text colours
  and each component's `tokens` against `tokens.css`, and `DESIGN_ICONS` against the glyphs of `icon.ts`.

Adding a component: add it to `DESIGN_COMPONENTS` (props typed, `acceptsChildren`, `slots`, the kit tokens it reads), then to
the renderer's map (#780 S3). Unknown names make every document that uses them invalid, by design.
