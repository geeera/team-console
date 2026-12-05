# Review 02-settings (de)

Keys: 173
Fixes: 13

- settings.gh.error.title: GitHub konnte nicht verbunden werden → GitHub-Verbindung fehlgeschlagen (length 1.57x)
- settings.projects.add: Projekt hinzufügen → Hinzufügen (length 1.64x; section context supplies "Projekt")
- settings.projects.error.title: Projekte konnten nicht geladen werden → Laden fehlgeschlagen (length 1.68x)
- settings.common.retry: Erneut versuchen → Wiederholen (length 1.78x)
- settings.step.how: So beheben Sie es → Lösung (length 1.7x)
- settings.add.refused.title: Projekt nicht hinzugefügt → Nicht hinzugefügt (length 1.47x)
- settings.add.unavailable.title: Prüfung nicht möglich → Nicht prüfbar (length 1.5x; matches step.unknown)
- settings.add.refused.body: Ein Schritt unten fehlt. Es wurde nichts gespeichert: Beheben Sie ihn und wählen Sie erneut „Prüfen“. → Ein Schritt unten fehlt. Es wurde nichts gespeichert: Beheben Sie ihn und wählen Sie erneut „Erneut prüfen“. (quoted label must equal settings.setup.checkAgain)
- settings.app.subInApp: Der Browser innerhalb einer anderen App kann nicht installieren. Öffnen Sie diese Seite in Safari. → Der integrierte Browser einer anderen App kann nichts installieren. Öffnen Sie diese Seite in Safari. (stiff calque)
- settings.app.subIos: Fügen Sie sie zum Home-Bildschirm hinzu. Sonst sendet das iPhone keine Mitteilungen. → Fügen Sie die App zum Home-Bildschirm hinzu. Sonst sendet das iPhone keine Mitteilungen. (lower-case "sie" ambiguous with polite form; explicit referent)
- settings.disc.body: Die Konsole widerruft ihren Zugriff auf {{login}} bei GitHub. Projekte bleiben in der Liste, aber Sie können erst nach erneutem Verbinden wieder aus der Konsole antworten oder ein Projekt hinzufügen. → Die Konsole widerruft ihren Zugriff auf das GitHub-Konto {{login}}. Projekte bleiben in der Liste, aber Sie können erst nach erneutem Verbinden wieder aus der Konsole antworten oder ein Projekt hinzufügen. (precision: access to the account)
- settings.add.unavailable.auth: Die Konsole kann sich nicht als App {{app}} bei GitHub anmelden: Ihr Schlüssel wurde ersetzt oder die App entfernt. Das betrifft das Setup der Konsole, nicht das Repository: Prüfen Sie die App anhand der Inhaber-Checkliste. Es wurde nichts gespeichert. → Die Konsole kann sich nicht als App {{app}} bei GitHub anmelden: Der Schlüssel der App wurde ersetzt oder die App entfernt. Das betrifft das Setup der Konsole, nicht das Repository: Prüfen Sie die App anhand der Inhaber-Checkliste. Es wurde nichts gespeichert. (capital "Ihr" read as polite form for the app's key)
- settings.add.unavailable.permission: GitHub hat das Lesen des Repositorys verweigert: Die neuen Berechtigungen der Konsolen-App sind nicht akzeptiert. Akzeptieren Sie sie in den Installationseinstellungen der App auf GitHub (Settings → Integrations → GitHub Apps → die App → Configure → Review request → Accept new permissions) und versuchen Sie es erneut. Es wurde nichts gespeichert. → GitHub hat das Lesen des Repositorys verweigert: Die neuen Berechtigungen der Konsolen-App wurden nicht akzeptiert. Akzeptieren Sie sie in den Installationseinstellungen der App auf GitHub (Settings → Integrations → GitHub Apps → die App → Configure → Review request → Accept new permissions) und versuchen Sie es erneut. Es wurde nichts gespeichert. (verb form)

## Open questions
1. settings.add.submit „Prüfen und hinzufügen“ is ~1.6x the English (also quoted in needConnect.lostBody); left as is. Shorten (e.g. „Hinzufügen“) if the form button is not full width?
2. settings.projects.add shortened to „Hinzufügen“ (drops „Projekt“); confirm acceptable.
3. GitHub UI paths quoted in English (Settings → Integrations …, „Only select repositories“) follow ru/en; native to decide on localising to a German GitHub UI.
