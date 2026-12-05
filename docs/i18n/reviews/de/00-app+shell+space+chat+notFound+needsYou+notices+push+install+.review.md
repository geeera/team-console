# Review de: 00-app+shell+space+chat+notFound+needsYou+notices+push+install+

Keys: 464
Fixes: 45

## Fixes
- `app.update.apply`: Aktualisieren → Update (button 217% of en; Update is the common German UI word)
- `shell.snoozed`: Hinweise pausiert → Mitteilungen stummgeschaltet (glossary: snooze = stummschalten; ru says notifications, not notices)
- `shell.skip`: Zum Inhalt → Zum Inhalt springen (standard German skip-link wording)
- `chat.notSent`: Nicht gesendet. Erneut versuchen → Nicht gesendet. Wiederholen (shorter, button-like)
- `chat.empty`: Noch nichts da. Sagen Sie dem PM, was Sie brauchen. → Hier ist noch nichts. Sagen Sie dem PM, was Sie brauchen. (colloquial "Noch nichts da")
- `needsYou.attention.label`: Projekte, die Sie brauchen → Projekte, die auf Sie warten (stiff calque; aligns with "Wartet auf Sie")
- `notices.markRead`: Als gelesen markieren → Gelesen markieren (length 175% of en)
- `notices.markAllRead`: Alle als gelesen markieren → Alle gelesen markieren (length 162% of en)
- `push.lead`: Eine Push-Mitteilung, wenn das Team Ihre Antwort braucht. Tippen darauf öffnet den Eintrag. → Eine Push-Mitteilung, wenn das Team Ihre Antwort braucht. Ein Tipp darauf öffnet den Eintrag. (ungrammatical-sounding "Tippen darauf öffnet")
- `push.off.body`: Schalten Sie sie ein, dann meldet sich dieses Gerät, sobald Ihre Antwort gebraucht wird: eine Frage, ein Design zur Freigabe, ein Release. → Schalten Sie sie ein, dann meldet sich dieses Gerät, sobald Ihre Antwort gebraucht wird: eine Frage, ein Entwurf zur Freigabe, ein Release. (glossary: designs = Entwürfe)
- `push.test.sentBody.one`: An {{n}} Gerät mit eingeschalteten Mitteilungen. Sie sollte innerhalb einer Minute ankommen. Falls nicht, prüfen Sie „Fokus“ und die Mitteilungen von Team Console in den Geräteeinstellungen. → An {{n}} Gerät mit eingeschalteten Mitteilungen. Der Test sollte innerhalb einer Minute ankommen. Falls nicht, prüfen Sie „Fokus“ und die Mitteilungen von Team Console in den Geräteeinstellungen. ("Sie" ambiguous with polite Sie; subject is the test)
- `push.test.sentBody.few`: An {{n}} Geräte mit eingeschalteten Mitteilungen. Sie sollte innerhalb einer Minute ankommen. Falls nicht, prüfen Sie „Fokus“ und die Mitteilungen von Team Console in den Geräteeinstellungen. → An {{n}} Geräte mit eingeschalteten Mitteilungen. Der Test sollte innerhalb einer Minute ankommen. Falls nicht, prüfen Sie „Fokus“ und die Mitteilungen von Team Console in den Geräteeinstellungen. ("Sie" ambiguous with polite Sie; subject is the test)
- `push.test.sentBody.many`: An {{n}} Geräte mit eingeschalteten Mitteilungen. Sie sollte innerhalb einer Minute ankommen. Falls nicht, prüfen Sie „Fokus“ und die Mitteilungen von Team Console in den Geräteeinstellungen. → An {{n}} Geräte mit eingeschalteten Mitteilungen. Der Test sollte innerhalb einer Minute ankommen. Falls nicht, prüfen Sie „Fokus“ und die Mitteilungen von Team Console in den Geräteeinstellungen. ("Sie" ambiguous with polite Sie; subject is the test)
- `push.test.sentBody.other`: An {{n}} Geräte mit eingeschalteten Mitteilungen. Sie sollte innerhalb einer Minute ankommen. Falls nicht, prüfen Sie „Fokus“ und die Mitteilungen von Team Console in den Geräteeinstellungen. → An {{n}} Geräte mit eingeschalteten Mitteilungen. Der Test sollte innerhalb einer Minute ankommen. Falls nicht, prüfen Sie „Fokus“ und die Mitteilungen von Team Console in den Geräteeinstellungen. ("Sie" ambiguous with polite Sie; subject is the test)
- `push.install.steps`: So fügen Sie sie zum Home-Bildschirm hinzu → So fügen Sie die App zum Home-Bildschirm hinzu ("sie" ambiguous with polite Sie)
- `push.denied.body`: Die App kann nicht erneut fragen. Erlauben Sie sie in den Einstellungen und kehren Sie dann zurück: → Die App kann nicht erneut fragen. Erlauben Sie Mitteilungen in den Einstellungen und kehren Sie dann zurück: ("sie" ambiguous with polite Sie)
- `push.error.server`: Der Server hat dieses Gerät nicht akzeptiert, daher wurde nichts gespeichert. Versuchen Sie es erneut; falls es sich wiederholt, sagen Sie es dem PM im Chat. → Der Server hat dieses Gerät nicht akzeptiert, daher wurde nichts gespeichert. Versuchen Sie es erneut; falls es sich wiederholt, informieren Sie den PM im Chat. (more natural)
- `push.error.device`: Der Browser konnte dieses Gerät nicht für Mitteilungen anmelden. Versuchen Sie es erneut. → Der Browser konnte dieses Gerät nicht für Mitteilungen registrieren. Versuchen Sie es erneut. ("anmelden" is a calque of subscribe)
- `install.card.mac`: Fügen Sie {{app}} zum Dock hinzu: Wählen Sie in Safari „Datei“ → „Zum Dock hinzufügen …“. → Fügen Sie {{app}} zum Dock hinzu: Wählen Sie in Safari „Ablage“ → „Zum Dock hinzufügen …“. (macOS German names the File menu "Ablage")
- `questions.problem.github-rate-limit`: GitHub bittet um Wartezeit → GitHub bittet um Geduld ("bittet um Wartezeit" is a calque)
- `answer.error.rate-limited`: GitHub bittet um Wartezeit → GitHub bittet um Geduld (same)
- `board.error.rate-limited.title`: GitHub bittet um Wartezeit → GitHub bittet um Geduld (same)
- `questions.section.design`: Design-Freigabe → Entwurfsfreigabe (glossary: designs = Entwürfe)
- `questions.previews.label`: Design-Screens, {{n}} → Entwurfs-Screens, {{n}} (glossary: designs = Entwürfe)
- `questions.previews.none`: Das Team hat diesem Design keine Screens angehängt. Was sich geändert hat, sehen Sie im PR auf GitHub. → Das Team hat diesem Entwurf keine Screens angehängt. Was sich geändert hat, sehen Sie im PR auf GitHub. (glossary: designs = Entwürfe)
- `questions.previews.noneNoPr`: Das Team hat diesem Design keine Screens angehängt. → Das Team hat diesem Entwurf keine Screens angehängt. (glossary: designs = Entwürfe)
- `questions.cost`: Aufwand und Risiko: → Kosten und Risiko: (ru "Цена" = cost; "Aufwand" is reserved for tier)
- `questions.costMissing`: Kein Aufwand angegeben — fragen Sie den PM → Keine Kosten angegeben — fragen Sie den PM (same)
- `answer.command.override`: Übersteuern → Umgehen ("Übersteuern" is a technical misnomer; ru = bypassing the checks)
- `answer.receipt.status.override`: Übersteuert → Umgangen (same)
- `answer.reason.title.override`: Release-Prüfungen übersteuern? → Release-Prüfungen umgehen? (same)
- `answer.confirm.goMessage`: Das Team startet das Release auf Ihre Antwort hin. Sie wird auf GitHub unter Ihrem Namen veröffentlicht. → Das Team startet das Release auf Ihre Antwort hin. Die Antwort wird auf GitHub unter Ihrem Namen veröffentlicht. ("Sie" ambiguous with polite Sie)
- `answer.confirm.untrustedMessage`: Jemand außerhalb des Teams hat ihn angelegt, und das Team handelt nach Ihrer Antwort als Entscheidung des Inhabers. Lesen Sie den Eintrag zuerst auf GitHub. → Jemand außerhalb des Teams hat ihn angelegt, und das Team führt Ihre Antwort als Entscheidung des Inhabers aus. Lesen Sie den Eintrag zuerst auf GitHub. (clumsy "handelt nach ... als")
- `answer.error.retry`: Erneut versuchen → Wiederholen (button 320% of en)
- `answer.error.owner-mismatchHint`: Das Repository des Projekts gehört zu einem anderen Konto. Verbinden Sie GitHub in den Einstellungen neu. → Das Repository des Projekts gehört einem anderen Konto. Verbinden Sie GitHub in den Einstellungen neu. (case: gehört + Dativ)
- `answer.error.in-progressHint`: Warten Sie ein paar Sekunden und versuchen Sie es erneut — sie wird nicht doppelt veröffentlicht. → Warten Sie ein paar Sekunden und versuchen Sie es erneut — die Antwort wird nicht doppelt veröffentlicht. (lower-case "sie" ambiguous with polite Sie)
- `answer.error.rate-limitedHint`: Versuchen Sie es in einer Minute erneut — sie wird nicht doppelt veröffentlicht. → Versuchen Sie es in einer Minute erneut — die Antwort wird nicht doppelt veröffentlicht. (same)
- `answer.error.offlineHint`: Die Antwort ist möglicherweise nicht angekommen. Versuchen Sie es erneut — sie wird nicht doppelt veröffentlicht. → Die Antwort ist möglicherweise nicht angekommen. Versuchen Sie es erneut — die Antwort wird nicht doppelt veröffentlicht. (same)
- `answer.error.unknownHint`: Die Konsole oder GitHub hat nicht geantwortet. Versuchen Sie es erneut — sie wird nicht doppelt veröffentlicht. → Die Konsole oder GitHub hat nicht geantwortet. Versuchen Sie es erneut — die Antwort wird nicht doppelt veröffentlicht. (same)
- `answer.error.needs-reasonHint`: Schreiben Sie, warum, und antworten Sie dann erneut. → Nennen Sie den Grund und antworten Sie dann erneut. (awkward "Schreiben Sie, warum,")
- `board.status.proposed`: Vorgeschlagen → Vorschlag (chip length 162% of en)
- `board.tierLabel`: Stufe: → Aufwand: (glossary: tier/complexity = Aufwand)
- `board.runs.log`: Vollständiges Lauf-Protokoll → Ganzes Lauf-Protokoll (link length 233% of en)
- `board.askAria`: Den PM zu einer Aufgabe fragen: eine wählen → Den PM zu einer Aufgabe fragen: Aufgabe wählen (stiff)
- `board.sections.emptyNextHint`: Verschieben Sie Aufgaben mit der Schaltfläche ⋯ einer Aufgabe aus dem Backlog hierher. → Verschieben Sie Aufgaben aus dem Backlog über deren ⋯-Schaltfläche hierher. (clumsy genitive chain)

## Open questions
1. "Übersteuern" → "Umgehen/Umgangen" (override): check other chunks for the same concept and align.
2. Length: "Demo verschieben", "Fehlgeschlagen", "CI fehlgeschlagen", "Wartet auf Sie" (tab/badge) exceed 135% with no shorter natural option; confirm on a 390 px device.
3. questions.section.owner "Aufgabe für Sie" (ru "Действие") may be confused with Aufgabe = task; owner to confirm.
4. shell.unpin "{{name}} lösen" is terse (Apple: Anheften/Lösen); owner to confirm vs "Anpinnen aufheben".
5. chat.you "Sie" as the sender label may read as the polite pronoun; alternative "Ich".
