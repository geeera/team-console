# Review: de / 01-plan+item+artifacts+designs+overview

Keys: 369
Fixes: 51

## Fixes

- `plan.freeze`: Sperre bis zur Demo am {{date}}: In diesen Sprint kommen keine neuen Aufgaben → Freeze bis zur Demo am {{date}}: In diesen Sprint kommen keine neuen Aufgaben (glossary: Freeze is a loanword everywhere)
- `item.err.frozen.title`: Der Sprint ist bis zur Demo gesperrt → Sprint im Freeze bis zur Demo (glossary: Freeze loanword)
- `plan.undone`: Zurückgesetzt: {{key}} ist wieder in {{where}} → Zurückgesetzt: {{key}} → {{where}} ('ist wieder in Backlog' lacked article/case; mirrors plan.moved)
- `item.notFound.title`: Aufgabe {{key}} existiert in {{name}} nicht → Keine Aufgabe {{key}} in {{name}} (stiff calque; shorter)
- `item.forbiddenRead.title`: Aufgaben sehen nur Inhaber → Aufgaben sieht nur der Inhaber (stiff word order, missing article)
- `item.err.forbidden.title`: Aufgaben ändern können nur Inhaber → Nur der Inhaber kann Aufgaben ändern (stiff word order, missing article)
- `item.decisionMeta`: {{key}} · {{time}} · Das Team liest sie beim nächsten Lauf → {{key}} · {{time}} · das Team liest sie beim nächsten Lauf (lower-case continuation as in en/ru)
- `item.statusHint.approved`: Zur Umsetzung beschlossen. Das Team nimmt sie der Reihe nach auf. → Zur Umsetzung beschlossen. Das Team nimmt sie in der Reihenfolge der Warteschlange auf. (omission: 'in queue order')
- `item.ev.pr`: Pull Request geöffnet → PR geöffnet (glossary: Pull request = PR)
- `item.err.conflict.see`: Ihre Version anzeigen → Andere Version anzeigen ('Ihre Version' reads as the polite 'your'; ru/en mean 'their' version)
- `item.err.conflict.hide`: Ihre Version ausblenden → Andere Version ausblenden (same: 'Ihre' ambiguity with polite Sie)
- `item.err.conflict.message`: Sie wurde um {{time}} geändert. Ihr Text steht noch in den Feldern. → Die Aufgabe wurde um {{time}} geändert. Ihr Text steht noch in den Feldern. (sentence-initial 'Sie' ambiguous with polite Sie)
- `item.err.changed.message`: Sie wurde geändert, während Sie auswählten. Aktualisieren Sie die Aufgabe und versuchen Sie es erneut. → Die Aufgabe wurde geändert, während Sie auswählten. Aktualisieren Sie die Aufgabe und versuchen Sie es erneut. (sentence-initial 'Sie' ambiguous with polite Sie)
- `item.err.notFound.message`: Sie wurde in diesem Projekt nicht gefunden. Bitte aktualisieren Sie die Aufgabe. → Die Aufgabe wurde in diesem Projekt nicht gefunden. Bitte aktualisieren Sie die Aufgabe. (sentence-initial 'Sie' ambiguous with polite Sie)
- `item.closedNote`: Die Aufgabe ist geschlossen: nicht benötigt. Sie ist nicht mehr auf dem Board, aber über die Suche auffindbar. → Die Aufgabe ist geschlossen: nicht benötigt. Auf dem Board erscheint sie nicht mehr, über die Suche ist sie aber auffindbar. (sentence-initial 'Sie' ambiguous with polite Sie)
- `item.err.timeout.message`: Die Konsole hat nicht geantwortet. Versuchen Sie es innerhalb einer Minute erneut – es entsteht kein Duplikat. Später aktualisieren Sie die Aufgabe zuerst. → Die Konsole hat nicht geantwortet. Versuchen Sie es innerhalb einer Minute erneut – die Änderung wird nicht doppelt angewendet. Danach aktualisieren Sie zuerst die Aufgabe. (awkward word order; 'kein Duplikat' inconsistent with item.err.network.message)
- `item.err.gone.message`: Das Team hat die Aufgabe bereits geändert. Bitte aktualisieren. → Das Team hat die Aufgabe bereits geändert. Aktualisieren Sie die Aufgabe. (elliptical 'Bitte aktualisieren.')
- `artifacts.type.design`: Designs → Entwürfe (glossary: designs = Entwürfe)
- `artifacts.typeOne.design`: Design → Entwurf (glossary: designs = Entwürfe)
- `artifacts.designs.loading`: Designs werden geladen… → Entwürfe werden geladen… (glossary: Entwürfe)
- `artifacts.designs.empty.title`: Noch keine Designs → Noch keine Entwürfe (glossary: Entwürfe)
- `artifacts.partial.design-issues`: Nicht alle Aufgaben mit Entwürfen werden angezeigt: Unter einem Label gibt es mehr als 100, so viele liest die Konsole auf einmal. → Nicht alle Aufgaben mit Entwürfen werden angezeigt: Unter einem Label gibt es mehr als die 100 Aufgaben, die die Konsole auf einmal liest. (meaning inverted: more than the console reads at once)
- `artifacts.partial.demo-issues`: Nicht alle Demo-Aufgaben werden angezeigt: Unter dem Label gibt es mehr als 100, so viele liest die Konsole auf einmal. → Nicht alle Demo-Aufgaben werden angezeigt: Unter dem Label gibt es mehr als die 100 Aufgaben, die die Konsole auf einmal liest. (meaning inverted: more than the console reads at once)
- `designs.row.open`: Design öffnen → Entwurf öffnen (glossary: Entwürfe)
- `designs.viewer.loading`: Design wird geladen… → Entwurf wird geladen… (glossary: Entwürfe)
- `designs.viewer.stageLabel`: Design-Screen → Entwurfs-Screen (glossary: Entwürfe)
- `designs.viewer.state.noAccess.title`: Kein Zugriff auf die Designdateien → Kein Zugriff auf die Entwurfsdateien (glossary: Entwürfe)
- `designs.viewer.state.noImages.title`: Dieses Design enthält keine Bilder → Dieser Entwurf enthält keine Bilder (glossary: Entwürfe)
- `designs.viewer.state.interactiveRefused.hintNone`: Dieses Design hat keine interaktive Version. → Dieser Entwurf hat keine interaktive Version. (glossary: Entwürfe)
- `designs.viewer.state.unavailable.title`: Design konnte nicht geladen werden → Entwurf konnte nicht geladen werden (glossary: Entwürfe)
- `overview.quietLabel`: Projekte ohne offene Fragen an Sie → Projekte, in denen nichts auf Sie wartet (meaning drift: 'nothing for you', not 'no open questions')
- `overview.snoozed`: Mitteilungen pausiert → Mitteilungen stummgeschaltet (glossary: Snooze = Stummschalten)
- `overview.snoozedUntil`: Mitteilungen pausiert bis {{until}} → Mitteilungen stummgeschaltet bis {{until}} (glossary: Snooze = Stummschalten)
- `overview.repos.byName`: Über den Namen hinzufügen → Per Name hinzufügen (length (2.3x heading); shorter synonym)
- `overview.repos.error.auth`: Die Konsole kann sich nicht als App {{app}} bei GitHub anmelden: Ihr Schlüssel wurde ersetzt oder die App entfernt. Das betrifft das Setup der Konsole, nicht die Repositorys: Prüfen Sie die App anhand der Inhaber-Checkliste. → Die Konsole kann sich nicht als App {{app}} bei GitHub anmelden: Der Schlüssel der App wurde ersetzt oder die App entfernt. Das betrifft das Setup der Konsole, nicht die Repositories: Prüfen Sie die App anhand der Inhaber-Checkliste. ('Ihr Schlüssel' reads as polite 'your key'; Repositorys → Repositories)
- `overview.repos.offline.list`: Keine Verbindung. Liste vom {{time}}. Ein Projekt lässt sich nur online hinzufügen. → Keine Verbindung. Stand der Liste: {{time}}. Ein Projekt lässt sich nur online hinzufügen. ('Liste vom {{time}}' wrong for a time value; matches item.offline 'Stand')
- `overview.repos.partial`: Die ersten {{n}} werden angezeigt. Fehlt das gesuchte Repository, entfernen Sie nicht benötigte aus der Installation der App auf GitHub oder fügen Sie es unten über den Namen hinzu. → Die ersten {{n}} werden angezeigt. Fehlt das gesuchte Repository, entfernen Sie nicht benötigte Repositories aus der Installation der App auf GitHub oder fügen Sie es unten über den Namen hinzu. (dangling adjective 'nicht benötigte'; Repositories)
- `overview.repos.lead`: Repositorys, die die App {{app}} in Ihrem Konto {{login}} sieht. → Repositories, die die App {{app}} in Ihrem Konto {{login}} sieht. (decided: plural Repositories)
- `overview.repos.leadApp`: Repositorys, die die App {{app}} in Ihrem Konto sieht. → Repositories, die die App {{app}} in Ihrem Konto sieht. (decided: plural Repositories)
- `overview.repos.listAria`: Repositorys auf GitHub → Repositories auf GitHub (decided: plural Repositories)
- `overview.repos.refreshedLive`: Liste aktualisiert. Repositorys: {{n}}. → Liste aktualisiert. Repositories: {{n}}. (decided: plural Repositories)
- `overview.repos.loading`: Repositorys werden von GitHub geladen… → Repositories werden von GitHub geladen… (decided: plural Repositories)
- `overview.repos.selectLink`: Repositorys auf GitHub auswählen → Repositories auf GitHub auswählen (decided: plural Repositories)
- `overview.repos.missing.body`: Die Konsole sieht nur Repositorys, auf die die App {{app}} Zugriff hat. Wählen Sie auf GitHub „All repositories“ oder fügen Sie die gewünschten hinzu, auch private. Kehren Sie danach hierher zurück: Die Liste aktualisiert sich von selbst. → Die Konsole sieht nur Repositories, auf die die App {{app}} Zugriff hat. Wählen Sie auf GitHub „All repositories“ oder fügen Sie die gewünschten hinzu, auch private. Kehren Sie danach hierher zurück: Die Liste aktualisiert sich von selbst. (decided: plural Repositories)
- `overview.repos.empty.title`: Die App {{app}} sieht noch keine Repositorys → Die App {{app}} sieht noch keine Repositories (decided: plural Repositories)
- `overview.repos.empty.body`: Fügen Sie Ihre Produkt-Repositorys in der Installation der App auf GitHub hinzu und kehren Sie hierher zurück: Die Liste aktualisiert sich von selbst. → Fügen Sie Ihre Produkt-Repositories in der Installation der App auf GitHub hinzu und kehren Sie hierher zurück: Die Liste aktualisiert sich von selbst. (decided: plural Repositories)
- `overview.repos.notInstalled.body`: Installieren Sie sie auf GitHub und wählen Sie Ihre Produkt-Repositorys aus. Kehren Sie danach hierher zurück: Die Liste aktualisiert sich von selbst. → Installieren Sie sie auf GitHub und wählen Sie Ihre Produkt-Repositories aus. Kehren Sie danach hierher zurück: Die Liste aktualisiert sich von selbst. (decided: plural Repositories)
- `overview.repos.needConnect.body`: Dann erscheinen hier die Repositorys, die die App {{app}} sieht. Bisher wurde nichts gesendet. → Dann erscheinen hier die Repositories, die die App {{app}} sieht. Bisher wurde nichts gesendet. (decided: plural Repositories)
- `overview.repos.lost.body`: Der Zugriff wurde widerrufen oder ist abgelaufen. Verbinden Sie GitHub erneut, um Repositorys zu sehen und ein Projekt hinzuzufügen. → Der Zugriff wurde widerrufen oder ist abgelaufen. Verbinden Sie GitHub erneut, um Repositories zu sehen und ein Projekt hinzuzufügen. (decided: plural Repositories)
- `overview.repos.error.title`: Repositorys konnten nicht geladen werden → Repositories konnten nicht geladen werden (decided: plural Repositories)
- `overview.repos.offline.body`: Die Repositorys werden geladen, sobald wieder eine Verbindung besteht. → Die Repositories werden geladen, sobald wieder eine Verbindung besteht. (decided: plural Repositories)

## Open questions
1. «Entwürfe» (glossary) now covers the Design artifact type and viewer; «Entwurf» also means a text draft (`item.draft`). Owner may prefer «Designs» to avoid the collision.
2. `overview.repos.row.add` «Hinzufügen» (10 chars vs 3) and `item.err.retry`/`designs.viewer.state.failed.retry` «Erneut versuchen»: over the 135% budget on a 390 px row; needs a layout check (alternatives «Neu»/«Wiederholen»).
3. `plan.undone` now mirrors `plan.moved` («Zurückgesetzt: KEY → WHERE») because `plan.backlog` = «Backlog» has no article; confirm the ru «снова в» nuance is not needed.
4. «Backlog» is used as masculine («in den Backlog»); confirm gender choice (der/das) across chunks.
5. «All repositories» is kept in English in `overview.repos.missing.body` as it is GitHub's UI label; confirm GitHub is shown in English to these customers.
