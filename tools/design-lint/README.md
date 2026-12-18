# design-lint

`node tools/design-lint/src/cli.ts` runs as the `lint` target of this project (so `nx run-many -t lint` and CI include it).
It fails on raw colours, lengths, durations and z-index values in console styles, on native date/time inputs (#307) and
selects (#1423), on native checkbox, radio and number inputs the kit does not draw (#1423 S7) and on `display: grid`
rules without a column template (#839).

## Native controls (`native-controls.ts`, #1423 S7)

In `libs/console/**` and `apps/console/src/**` templates and components (specs aside), an `<input>` whose `type` is
`checkbox`, `radio` or `number` (static or bound), or a text input given `inputmode="numeric|decimal"` by hand, fails:
the browser draws it, so it has the OS's height, edge and font. Use the kit: `Switch`, `Choice`/`CheckRow`,
`SegmentedRadio` (≤ 4 values; more is a `Select`), `ToggleChip`, `NumberInput`, `TimeField`. It passes when:

- the checkbox or radio sits inside `<label tc-choice>` or `<label tc-segment>`, whose row draws it (`.tc-check-glyph`,
  the segment) over the native input that keeps the semantics;
- the file is a kit primitive (`libs/console/shared/ui/src/lib/**`, stories excluded), where native inputs are wrapped;
- the element directly follows `<!-- native-control-ok: <why> -->` (only whitespace between, a reason required). The
  comment covers that one element. There is none today.

What it does not see: the check reads the markup, not what a binding evaluates to. A `type` bound to a single literal
(`[type]="'checkbox'"`) is caught; a computed or concatenated one (`[type]="kind()"`, `[type]="'check' + 'box'"`,
`[attr.type]="isList ? 'radio' : 'text'"`) is not, nor is a type set from code (`input.type = …`). Such a binding
sidesteps the rule, so review it like a native control: there is never a reason to write one instead of the kit's
primitive.

## Grid baseline (`grid-columns-baseline.json`)

Rules that predate the grid check are listed per file with their hit count. The baseline is empty now: 0 hits in 0 files
(194 in 109 when it was recounted in #898), so every `display: grid` rule sets its columns or carries a
`grid-columns-ok` reason. The file stays, as `{}`, because the check reads it and compares it with the base branch.

- A file may not have more hits than its baseline count; an unlisted file allows none.
- The baseline may only shrink. In CI the check reads the file at `NX_BASE` (the PR merge-base, or the previous commit
  on a push to `dev`) and fails when any file's count is higher than there. Locally `NX_BASE` is unset, so the check is
  skipped; run `NX_BASE=origin/dev node tools/design-lint/src/cli.ts` to try it.
- Fix a hit by setting the columns (`grid-template-columns: minmax(0, 1fr)`), or annotate a rule that really wants
  implicit columns with `/* grid-columns-ok: <why> */` inside it.
- After burning down hits, lower the numbers with `node tools/design-lint/src/cli.ts --write-grid-baseline`.
- Nested CSS is judged rule by rule: a rule that nests other rules is still checked on its own declarations.
