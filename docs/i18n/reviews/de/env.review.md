# env (de) review
Keys: 121. Fixes: 11 (13 entries counting the unseen plural group). Params and key paths validated against ref.

- project.none: Für das Projekt muss {{list}} nichts gesetzt werden. → In {{list}} muss für das Projekt nichts gesetzt werden. ({{list}} = "stage und auf Ihrem Computer" was ungrammatical)
- sum.unseen.*: clumsy "Eine weitere Einstellung ({{n}})" → "{{n}} weitere Einstellung(en) kann die Konsole von hier nicht sehen – setup prüft sie:" (few/many/other identical)
- sum.jump: Zur ersten fehlenden → Zur ersten fehlenden Einstellung (dangling adjective)
- st.unseen: Von hier nicht sichtbar → Hier nicht sichtbar (chip length 153% → 127%)
- g.impact: ohne ihn → ohne sie (gender: Einstellung)
- g.how: So setzen Sie ihn → So wird sie gesetzt (gender)
- g.src.owner/generated/app: "ihn" pronouns removed (Eingabe durch Sie / Von setup erzeugt / Von setup mit der GitHub App erstellt)
- g.ruOnly: Der Anleitungstext ist derzeit nur auf Russisch. → Die Anleitung gibt es derzeit nur auf Russisch.

Open questions
1. sum.other: is {{this}} an env name (e.g. "stage")? Assumed yes: "die Konsole {{this}}".
2. project.none: is {{list}} env names joined with list.and/local? Assumed yes ("In stage und auf Ihrem Computer").
