# Review 05-runners (de)

Keys: 354. Fixes: 49 (37 are the mechanical Rechner → Computer unification, 12 are wording/length). Placeholders and key paths verified equal to ref; plural groups (`one` vs identical `few/many/other`) OK; no du/dein; quotes are „…“.

## Wording and length fixes
- runners.refresh: Aktualisieren → Neu laden (button at 186 % of en)
- runners.forbidden.title: Runner verwaltet der Kontoinhaber → Runner werden vom Kontoinhaber verwaltet (stiff)
- runners.policy.any: Beliebiger Runner → Jeder Runner (length)
- runners.policy.failover: Bevorzugt und Ersatz → Bevorzugt mit Ersatz (natural)
- runners.policy.fallback: Ersatz-Runner in Reihenfolge → Ersatz in Reihenfolge (length, matches "Ersatz hinzufügen")
- runners.enroller.open: Als meinen beanspruchen → Beanspruchen (length; aria/title keep the full phrase)
- runners.suspect.open: Markierung entfernen → Zurücksetzen (length)
- runners.pending.title: Noch nicht verwendete Codes → Offene Codes (length)
- runners.wizard.closeConfirm.confirm: Zurückziehen und schließen → Zurückziehen & schließen (length)
- runners.wizard.confirm.title: Ein Rechner möchte sich verbinden → Computer möchte sich verbinden (length)
- runners.err.openTeam: Team-Einstellungen öffnen → Team-Einstellungen (length)
- runners.wizard.online.update: So aktualisieren Sie → Update-Anleitung (length, link label)
- runners.err.accessSourceHosted: "geht nie an … Zugangsquelle" → "kommt nie auf … zum Einsatz … Zugriffsquelle" (calque; Zugriffsquelle matches the term in another chunk)

## Term unification: Rechner → Computer
Rechner/Rechners/Rechnercode → Computer/Computers/Computer-Code in: lead, machines, entry.sub, empty.body, card.host, card.pause.manual, enrol.lead, enrol.expires, revoke.itemAgain, policy.note, dispatch.lead, dispatch.actionsHint (quoted marker is now „nur eigener Computer“), suspect.itemYours, pending.lead, pending.withdrawMessage, wizard.lead, err.changed, command.noSecrets, linux.lead/prepareTitle/prepareRegion/prepareCopyAria/enrolBody/phone, waiting, confirm.compareBody/fingerprint/host/takenQ/takenA, online.selfCheck, rejected.body, expired.body, pollFailing, pollRateLimited, live.bound.

## Settled points
- enrol → "verbinden" throughout; "Verbindungscode" matches the key labels (Einmalcode kept as the plain-language synonym in the empty state and lead).
- Zuweisung for placement; Widerrufen for revoke kept; Jobs per decided table; Apple wording ("Apple-Menü → Über diesen Mac", Chip/Prozessor, Terminal) is correct.

## Open questions
1. "Widerrufen" as the revoke button and state ("Runner widerrufen", "(widerrufen)"): grammatically fine for key revocation, but a native may prefer "Sperren". Owner decision.
2. runners.suspect.open "Zurücksetzen" is vague without context (en "Clear mark"); alternative "Verdacht aufheben" is longer (17 chars). Native check.
3. Marker quoted in policy.note/dispatch.actionsHint, „nur eigener Computer“, has no key of its own here (the label lives elsewhere, probably the job-marker chunk). Verify it matches that label.
4. Ellipsis style differs across chunks: this chunk uses "Wird gespeichert…" (no space), others use "Wird angelegt …" (space). Pick one project-wide.
5. Unavoidable over-135 % short labels (Speichern, Kopieren, Schließen, Beanspruchen, Zuletzt gemeldet) are absolute-width small; confirm with the 390 px e2e.
