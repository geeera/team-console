# Review 03-commands+ui (de)

Keys: 351
Fixes: 29

## Fixes
- `commands.status.owner`: Auf Ihren Wunsch pausiert seit {{time}} → Von Ihnen pausiert seit {{time}} (length, natural)
- `commands.status.ownerNoTime`: Auf Ihren Wunsch pausiert → Von Ihnen pausiert (length (192%), natural)
- `commands.status.errB`: GitHub hat nicht geantwortet. Solange der Status unbekannt ist, sind die Befehle gesperrt: Es ist z. B. unklar, ob das Projekt pausiert ist. → GitHub hat nicht geantwortet. Solange der Status unbekannt ist, sind die Befehle gesperrt – sonst könnten Sie etwa ein bereits pausiertes Projekt erneut pausieren. (meaning drift: example dropped)
- `commands.resume.hint`: Geplante Läufe nehmen die Arbeit ab dem nächsten wieder auf. Früher starten Sie mit „Jetzt starten“. → Geplante Läufe nehmen die Arbeit mit dem nächsten Lauf wieder auf. Früher starten Sie mit „Jetzt starten“. (unclear elliptical phrasing)
- `commands.dialog.resumeBody`: Geplante Läufe nehmen die Arbeit ab dem nächsten wieder auf. Früher starten Sie mit „Jetzt starten“. → Geplante Läufe nehmen die Arbeit mit dem nächsten Lauf wieder auf. Früher starten Sie mit „Jetzt starten“. (unclear elliptical phrasing)
- `commands.setup.warn`: Fügen Sie das Token nur in diese verdeckte Eingabe ein – nie in den Chat, in eine Aufgabe oder bei einem Agenten. Falls es offengelegt wurde, erzeugen Sie es in Claude Code neu: Das alte wird ungültig. → Fügen Sie das Token nur in diese verdeckte Eingabe ein – nie in den Chat, in eine Aufgabe oder an einen Agenten. Falls es offengelegt wurde, erzeugen Sie es in Claude Code neu: Das alte wird ungültig. (wrong preposition (an einen Agenten))
- `commands.dialog.pause1`: Ein laufender Lauf beendet seine Arbeit noch. → Ein aktuell laufender Lauf wird noch zu Ende geführt. (awkward «laufender Lauf… beendet seine Arbeit»)
- `commands.dialog.reasonHint`: Landet im Lauf-Protokoll, einem öffentlichen GitHub-Kommentar. → Wird im Lauf-Protokoll vermerkt, einem öffentlichen GitHub-Kommentar. (stiff/colloquial «Landet»)
- `commands.error.notConfigured`: Der Start von „{{slot}}“ ist hier nicht eingerichtet. Aktualisieren Sie den Status, um zu sehen, was einzurichten ist. → „Jetzt starten“ ist für „{{slot}}“ nicht eingerichtet. Aktualisieren Sie den Status, um zu sehen, was einzurichten ist. (quoted label must equal commands.group.run; drift)
- `commands.batch.why.design`: ein Design: erst ansehen → ein Entwurf: erst ansehen (glossary: designs = Entwürfe)
- `commands.batch.body`: Das Team empfiehlt, diese freizugeben; bei keiner geht es um Geld, ein Release, Rechtliches, Zugriff oder ein Design. Entfernen Sie das Häkchen bei allem, was Sie selbst entscheiden möchten. → Das Team empfiehlt, diese freizugeben; bei keiner geht es um Geld, ein Release, Rechtliches, Zugriff oder einen Entwurf. Entfernen Sie das Häkchen bei allem, was Sie selbst entscheiden möchten. (glossary: designs = Entwürfe)
- `commands.batch.partial.one`: {{ok}} von {{n}} freigegeben. Nicht eingetragen: {{ids}} – GitHub hat nicht geantwortet. Versuchen Sie es erneut: Bereits Eingetragenes wird nicht doppelt gepostet. → {{ok}} von {{n}} freigegeben. Nicht eingetragen: {{ids}} – GitHub hat nicht geantwortet. Versuchen Sie es erneut: Bereits Eingetragenes wird nicht doppelt eingetragen. (consistent term «eingetragen» (not «gepostet»))
- `commands.batch.partial.few`: {{ok}} von {{n}} freigegeben. Nicht eingetragen: {{ids}} – GitHub hat nicht geantwortet. Versuchen Sie es erneut: Bereits Eingetragenes wird nicht doppelt gepostet. → {{ok}} von {{n}} freigegeben. Nicht eingetragen: {{ids}} – GitHub hat nicht geantwortet. Versuchen Sie es erneut: Bereits Eingetragenes wird nicht doppelt eingetragen. (consistent term «eingetragen» (not «gepostet»))
- `commands.batch.partial.many`: {{ok}} von {{n}} freigegeben. Nicht eingetragen: {{ids}} – GitHub hat nicht geantwortet. Versuchen Sie es erneut: Bereits Eingetragenes wird nicht doppelt gepostet. → {{ok}} von {{n}} freigegeben. Nicht eingetragen: {{ids}} – GitHub hat nicht geantwortet. Versuchen Sie es erneut: Bereits Eingetragenes wird nicht doppelt eingetragen. (consistent term «eingetragen» (not «gepostet»))
- `commands.batch.partial.other`: {{ok}} von {{n}} freigegeben. Nicht eingetragen: {{ids}} – GitHub hat nicht geantwortet. Versuchen Sie es erneut: Bereits Eingetragenes wird nicht doppelt gepostet. → {{ok}} von {{n}} freigegeben. Nicht eingetragen: {{ids}} – GitHub hat nicht geantwortet. Versuchen Sie es erneut: Bereits Eingetragenes wird nicht doppelt eingetragen. (consistent term «eingetragen» (not «gepostet»))
- `commands.batch.error.rate`: GitHub bittet um Geduld. Versuchen Sie es in einer Minute erneut – Bereits Eingetragenes wird nicht doppelt gepostet. → GitHub bittet um Geduld. Versuchen Sie es in einer Minute erneut – Bereits Eingetragenes wird nicht doppelt eingetragen. (consistent term «eingetragen»)
- `commands.batch.error.offline`: Keine Verbindung zum Server. Versuchen Sie es erneut, sobald Sie wieder online sind – Bereits Eingetragenes wird nicht doppelt gepostet. → Keine Verbindung zum Server. Versuchen Sie es erneut, sobald Sie wieder online sind – Bereits Eingetragenes wird nicht doppelt eingetragen. (consistent term «eingetragen»)
- `commands.batch.error.github`: GitHub hat nicht geantwortet. Versuchen Sie es erneut – Bereits Eingetragenes wird nicht doppelt gepostet. → GitHub hat nicht geantwortet. Versuchen Sie es erneut – Bereits Eingetragenes wird nicht doppelt eingetragen. (consistent term «eingetragen»)
- `commands.next.changedNone`: Der aktuelle Sprint ist beendet worden, während dieser Dialog offen war. Prüfen Sie das Datum und legen Sie erneut an. → Der aktuelle Sprint wurde beendet, während dieser Dialog offen war. Prüfen Sie das Datum und legen Sie erneut an. (stiff perfect passive)
- `commands.snooze.forever`: Stumm, bis Sie sie wieder einschalten → Stummgeschaltet, bis Sie sie wieder einschalten (consistent with snooze term)
- `commands.snooze.back`: Jetzt einschalten → Wieder einschalten («Jetzt» not in source; button)
- `commands.snooze.nopush`: Push ist auf diesem Gerät ausgeschaltet → Push-Mitteilungen auf diesem Gerät aus (decided term Push-Mitteilungen)
- `commands.snooze.dialog.forever`: Bis ich sie einschalte → Bis ich sie wieder einschalte (dropped «back on»)
- `commands.snooze.dialog.urgentHint`: Das Team hat sich selbst angehalten, eine Release-Entscheidung ist nötig. → Wenn das Team sich selbst anhält oder eine Release-Entscheidung nötig ist. (comma splice)
- `commands.request.up`: Hoch → Höher (informal «Hoch»)
- `commands.request.down`: Runter → Tiefer (informal «Runter»)
- `commands.request.one`: Eine Anfrage auf einmal: anderer Sprint oder Platz in der Warteschlange. Die Wahl des einen setzt das andere zurück. Das Team legt Tier und Fehlerschwere fest; ist eines falsch, sagen Sie es dem PM. → Eine Anfrage auf einmal: anderer Sprint oder Platz in der Warteschlange. Die Wahl des einen setzt das andere zurück. Das Team legt Aufwand und Fehlerschwere fest; ist einer falsch, sagen Sie es dem PM. (glossary: Tier = Aufwand)
- `commands.request.conflict`: Die Aufgabe hat sich geändert, während dieses Formular offen war: Sie liegt jetzt in {{where}}. Die Werte sind aktualisiert – prüfen Sie sie und senden Sie erneut. → Die Aufgabe hat sich geändert, während dieses Formular offen war. Jetzt: {{where}}. Die Werte sind aktualisiert – prüfen Sie sie und senden Sie erneut. («in {{where}}» ungrammatical with «kein Sprint (Backlog)»)
- `commands.request.notIssue`: Das ist ein Pull Request, keine Aufgabe. Nichts eingetragen. → Das ist ein PR, keine Aufgabe. Nichts eingetragen. (glossary: PR)

## Open questions
1. „Lauf-Protokoll“ (glossary term) is 200% of „Run log“ on banner/status/result buttons; consider „Protokoll“ if it truncates at 390 px.
2. `commands.request.prio` „Warteschlange“ (12 chars) in a segmented control next to Höher/Unverändert/Tiefer; a shorter label (e.g. „Rang“) needs an owner decision.
3. `commands.snooze.nopushFix` „In Einstellungen einschalten“ is elliptical (grammatically „In den Einstellungen“) but kept for length.
4. `commands.dialog.sending` „Sende …“ vs „Wird gesendet …“ (longer); kept short.
