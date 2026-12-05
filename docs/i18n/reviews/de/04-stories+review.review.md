# Review 04-stories+review (de)

Keys: 318
Fixes: 33

- `stories.demoLeaf.in`: Demo am 16. Oktober · in {{n}} Tg. → Demo am 16. Oktober · in {{n}} Tagen (written out per decided table)
- `stories.button.disabled`: Nicht verfügbar → Deaktiviert (literal state name, shorter than "Nicht verfügbar" (188%))
- `stories.card.title`: Design-Kit und Tokens von Paper Desk übernehmen? → Design-Kit und Tokens von Paper Desk freigeben? (approve = freigeben (binding))
- `stories.field.reasonHint`: Das Team sieht ihn im Kommentar → Das Team sieht ihn in einem Kommentar (natural article)
- `stories.field.searchLabel`: Nach Namen suchen → Nach Namen filtern ("Filter by", not "search")
- `stories.stateBlock.errorTitle`: Projekte konnten nicht geladen werden → Projekte nicht abrufbar (length 168% -> ~105%)
- `stories.stateBlock.unavailableTitle`: Konnte nicht gelesen werden → Nicht lesbar (length 169% -> 71%)
- `stories.sheet.confirmedKept`: Unverändert gelassen → Unverändert (length 200%)
- `stories.sheet.pausePoint1`: Ein laufender Lauf wird noch zu Ende geführt. → Ein aktiver Lauf wird noch abgeschlossen. ("laufender Lauf" tautology)
- `stories.sheet.pausePoint2`: Folgende geplante Läufe enden sofort. → Weitere geplante Läufe enden sofort. ("Folgende" ambiguous)
- `stories.sheet.reasonHint`: Kommt ins Lauf-Protokoll. → Wird im Lauf-Protokoll vermerkt. (stiff "Kommt ins")
- `stories.sheet.dateMessage`: Die Demo ist derzeit am {{date}}. → Die Demo findet derzeit am {{date}} statt. ("ist am" unidiomatic)
- `stories.sheet.runNotConfigured`: Der Start von „QA“ ist hier nicht eingerichtet. Aktualisieren Sie den Status, um zu sehen, was einzurichten ist. → „Jetzt starten“ ist für „QA“ hier nicht eingerichtet. Aktualisieren Sie den Status, um zu sehen, was einzurichten ist. (quoted label must equal runOpen label; "Der Start von" calque)
- `stories.sheet.linkMessage`: Öffnen Sie vor Ihrer Entscheidung den PR und sehen Sie sich die Details an. → Sehen Sie sich vor der Entscheidung die Details im PR an. (shorter, same meaning)
- `stories.sheet.linkTitle`: Erst das Design ansehen → Erst den Entwurf ansehen (Entwurf = design (decided table))
- `stories.sheet.linkLabel`: PR mit dem Design öffnen → PR mit dem Entwurf öffnen (Entwurf)
- `stories.sheet.linkOpen`: Erst das Design ansehen … → Erst den Entwurf ansehen … (Entwurf)
- `stories.sheet.fullTitle`: Ein Design im Vollbild → Ein Entwurf im Vollbild (Entwurf)
- `stories.statusCard.blockedBody`: Die App kann nicht erneut fragen. Erlauben Sie sie in den Einstellungen. → Die App kann nicht erneut fragen. Aktivieren Sie die Mitteilungen in den Einstellungen. ("Erlauben Sie sie" clumsy)
- `stories.recommendation.long`: /approve – wip/craft-i18n ohne Merge schließen: Die Strings wandern in #34 in die gemeinsame i18n-Bibliothek, und der aktive Branch müsste jeden Sprint neu gerebaset werden, ohne Nutzen für die Anwender → /approve – wip/craft-i18n ohne Merge schließen: Die Strings wandern in #34 in die gemeinsame i18n-Bibliothek, und den Branch am Leben zu halten kostet jeden Sprint ein Rebase, ohne Nutzen für die Anwender ("neu gerebaset" machine-like)
- `stories.stat.failed`: 2 fehlgeschlagene Läufe → 2 Läufe mit Fehler (length 177% -> ~138%)
- `stories.stat.ciFailed`: 1 PR fehlgeschlagen → 1 PR mit Fehler (length 173%)
- `stories.checkRow.long`: Ein sehr langer Fragentitel, der über mehrere Zeilen umbricht und die Markierung links nicht verschieben darf → Ein sehr langer Fragentitel, der über mehrere Zeilen umbricht und die Markierung nicht verschieben darf ("links" not in source)
- `stories.choice.hour`: Eine Stunde → Für eine Stunde ("For an hour", consistent with "Für wie lange")
- `stories.choice.week`: Eine Woche → Für eine Woche (same)
- `stories.choice.backlogHint`: Ohne Sprint: Sie nehmen sie später in den Plan auf. → Ohne Sprint: Sie planen die Aufgabe später ein. (ambiguous "sie")
- `stories.tabs.pulls`: PR 4 → PRs 4 (plural PRs, as elsewhere)
- `stories.tabs.ciFailed`: CI fehlgeschlagen → CI-Fehler (length 189%)
- `stories.tabs.finished`: Abgeschlossen → Beendet (length 162%)
- `review.lead`: Designs, die auf Ihre Freigabe warten, und die offene Sprint-Demo. → Entwürfe, die auf Ihre Freigabe warten, und die offene Sprint-Demo. (Entwürfe (decided table))
- `review.listLabel`: Designs und Demo zur Entscheidung → Entwürfe und Demo zur Entscheidung (Entwürfe)
- `review.emptyTitle`: Derzeit keine Designs zur Freigabe und keine offene Demo → Derzeit keine Entwürfe zur Freigabe und keine offene Demo (Entwürfe)
- `review.emptyHint`: Sobald das Team ein Mockup schickt oder die Demo öffnet, erscheint sie hier. → Sobald das Team einen Entwurf schickt oder die Demo öffnet, erscheint das hier. (Mockup -> Entwurf; ambiguous "sie")

## Open questions
1. `stories.field.langEn`/`langRu`: ref uses endonyms (English / Русский); de has "English" + "Russisch". Endonyms for both, or translate both?
2. `stories.list.unpin` "Lösen" (ru Открепить) is weak; "Anheftung lösen" if it fits?
3. "Blatt" for sheet (openSheet, openFooter): Apple's German HIG says "Sheet"; owner decision.
4. `demoLeaf.in` "in {{n}} Tagen" is wrong for n=1; fine only if the story uses n>1.
5. `stateBlock.deskStamp` "Alles entschieden" is 155% of en; shorter option "Entschieden".
