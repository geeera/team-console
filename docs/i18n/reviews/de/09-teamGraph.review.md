# 09-teamGraph review (de)

Keys: 106; fixes: 6

- `teamGraph.state.waitingYou`: Wartet auf Sie → wartet auf Sie
- `teamGraph.state.off`: Aus → aus
- `teamGraph.merge.open`: PRs wartend: {{n}} → wartende PRs: {{n}}
- `teamGraph.merge.mergedRun`: gemergt im Lauf: {{n}} → in diesem Lauf gemergt: {{n}}
- `teamGraph.details.waitsRunner`: wartet auf Runner → wartet auf einen Runner
- `teamGraph.a11y.hint`: Mit den Pfeiltasten wechseln Sie in Arbeitsreihenfolge zwischen den Stufen, mit Pos1 und Ende springen Sie zur ersten und letzten, mit Enter öffnen Sie die Details einer Stufe. → Mit den Pfeiltasten wechseln Sie entlang des Arbeitsablaufs zwischen den Stufen, mit Pos1 und Ende springen Sie zur ersten bzw. letzten Stufe, mit Enter öffnen Sie deren Details.

Reasons: chips lower-case like `frei` (ru all lower-case; glossary capital form is the needs-you list, not this chip); `gemergt im Lauf` and `PRs wartend` stiff; `wartet auf einen Runner` article; a11y hint smoother.

Open questions:
1. `state.failed` kept as `{{n}} Fehler` (length; catalogue uses it) rather than `fehlgeschlagen`.
2. If chips are CSS-capitalised, the lower-case start is harmless.
