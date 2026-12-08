# tc-design

Checks, revises and renders `tc-design/v1` design documents (#780 «Живые блоки»): the designer agent's
`docs/design/<N-slug>/<round>/design.json`. The schema, the component registry (`DESIGN_COMPONENTS`) and the one check
(`checkDesignDoc` / `parseDesignDoc`) live in `@shared/contracts`; this tool only finds files and reports.

```
npx nx build tc-design                      # dist/tools/tc-design/tc-design.mjs, one dependency-free file
node dist/tools/tc-design/tc-design.mjs check 'docs/design/**/design.json'
```

```
node dist/tools/tc-design/tc-design.mjs apply docs/design/781-team/v4/design.json revision.json
node dist/tools/tc-design/tc-design.mjs shoot docs/design/781-team/v4/design.json --renderer renderer.html [--lang ru]
node dist/tools/tc-design/tc-design.mjs registry   # components, props, slots, icons and token names, as JSON
npx nx run tc-design:vendor                 # dist/tools/tc-design/vendor/: tc-design.mjs, renderer.html, SOURCE.json
```

- **apply** (#1172) takes a revision as `GET …/designs/:issue/revisions/:id` answers it and replays its ops on the
  round's file with the contract's `replayDesignOps`, then checks the whole document: the designer agent never edits
  the file by hand for an op. An op that no longer fits is listed as `not-applied` (exit 3), never dropped. Words,
  comments and the note are printed as one JSON string each, data for the designer, never run.
- **shoot** (#1172) draws every frame in each of its themes through the renderer page (the S3 page the api Worker
  serves at `/design-renderer/`) in Playwright's Chromium at 2×, into the round folder as
  `<mac|phone|custom>-<NN>-<frame id>-<theme>.png`, and writes `screens.json` with `device`, `theme`, `state`,
  `variant` and `picked` (the frames of the document's `picked` variant). Playwright comes from the cwd's packages;
  the page and its host are served on `http://tc-design.invalid` and every other request is refused. Shots of
  frames that are gone are removed; no other file of the folder is touched. More than 38 shots is refused (the
  board lists 40 files per issue).
- **registry** prints what a document may name, straight from the contract the check enforces, so the designer
  never works from a copy that drifted.
- **vendor** builds what the plugin's designer step copies, with each file's sha256 and the commit.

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
