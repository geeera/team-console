# Review: 08-actions+permissionNotAccepted+gate+schedule (de)

- Keys: 308 (leaf strings)
- Fixes: 24 (all in the .de.json)

## Fixes

- `actions.title`: Ausführung auf GitHub Actions → Auf GitHub Actions ausführen (length 138% -> 133%, imperative like the switch title)
- `actions.row.title`: Ausführung auf GitHub Actions → Auf GitHub Actions ausführen (same label as actions.title)
- `actions.sum.ready`: Alles bereit – es fehlt nur noch das Einschalten → Bereit zum Einschalten (length 178% of en)
- `actions.run.state.failed`: Fehlgeschlagen → Fehler (chip length 233%)
- `gate.ci.fail`: CI fehlgeschlagen → CI-Fehler (chip length 189%)
- `actions.pr.err.rate`: Einen PR können Sie später wieder öffnen, um {{time}}. → Ab {{time}} können Sie wieder einen PR öffnen. (stiff word order)
- `actions.pr.err.tampered`: Die Konsole konnte keinen sauberen PR öffnen: Der Branch mit ihrem Namen wurde verändert, und die Konsole hat diesen PR geschlossen. Löschen Sie den Branch auf GitHub und versuchen Sie es erneut – oder fügen Sie die Datei selbst hinzu. → Die Konsole konnte keinen sauberen PR öffnen: Der Konsolen-Branch wurde verändert, deshalb hat die Konsole diesen PR geschlossen. Löschen Sie den Branch auf GitHub und versuchen Sie es erneut – oder fügen Sie die Datei selbst hinzu. (ambiguous lower-case "ihrem"; shorter (149% -> ~140%))
- `actions.perm.why.ruleset`: Schützen Sie den Branch {{branch}} mit einer Regel (Ruleset): nur per PR, ohne Ausnahme für Apps. Dann kann selbst eine gehackte Konsole nicht direkt hineinschreiben. → Schützen Sie den Branch {{branch}} mit einer Regel (Ruleset): nur per PR, ohne Ausnahme für Apps. Dann kann selbst eine kompromittierte Konsole nicht direkt hineinschreiben. ("gehackt" is colloquial; "compromised" = kompromittiert)
- `actions.switch.blocked.one`: Zuerst die Schritte oben: {{n}} Schritt fehlt. → Erledigen Sie zuerst die Schritte oben: {{n}} Schritt fehlt. (verbless fragment)
- `actions.switch.blocked.few`: Zuerst die Schritte oben: {{n}} Schritte fehlen. → Erledigen Sie zuerst die Schritte oben: {{n}} Schritte fehlen. (plural group kept identical)
- `actions.switch.blocked.many`: Zuerst die Schritte oben: {{n}} Schritte fehlen. → Erledigen Sie zuerst die Schritte oben: {{n}} Schritte fehlen. (plural group kept identical)
- `actions.switch.blocked.other`: Zuerst die Schritte oben: {{n}} Schritte fehlen. → Erledigen Sie zuerst die Schritte oben: {{n}} Schritte fehlen. (verbless fragment)
- `gate.requirements`: Welche Urteile nötig sind → Nötige Urteile (heading length 167%)
- `gate.unjudged`: Das Gate konnte den PR nicht bewerten: Die Richtlinie wurde nicht gelesen. Ein solcher PR besteht nicht. → Das Gate konnte den PR nicht bewerten: Die Richtlinie konnte nicht gelesen werden. Ein solcher PR besteht nicht. ("could not be read" was rendered as "was not read")
- `gate.source.github`: Über den Merge entscheidet das Gate von GitHub; das Gate der Konsole läuft im Schatten mit. → Über den Merge entscheidet das Gate von GitHub; das Gate der Konsole läuft im Schattenmodus mit. (glossary: Schattenmodus)
- `gate.switch.current.github`: Derzeit entscheidet das Gate von GitHub; das Gate der Konsole läuft im Schatten mit. → Derzeit entscheidet das Gate von GitHub; das Gate der Konsole läuft im Schattenmodus mit. (glossary: Schattenmodus)
- `gate.switch.confirm.githubBody`: Über den Merge entscheidet wieder das Gate von GitHub; das Gate der Konsole läuft weiter im Schatten mit. → Über den Merge entscheidet wieder das Gate von GitHub; das Gate der Konsole läuft weiter im Schattenmodus mit. (glossary: Schattenmodus)
- `gate.shadow.agree`: Schatten: Die Gates von GitHub und der Konsole stimmen überein. → Schattenmodus: Die Gates von GitHub und der Konsole stimmen überein. (glossary: Schattenmodus)
- `gate.shadow.mismatch`: Schatten: Die Gates weichen voneinander ab ({{keys}}). → Schattenmodus: Die Gates weichen voneinander ab ({{keys}}). (glossary: Schattenmodus)
- `gate.shadow.none`: Schatten: Die Gates wurden noch nicht verglichen. → Schattenmodus: Die Gates wurden noch nicht verglichen. (glossary: Schattenmodus)
- `schedule.consent.body`: Das Team startet dann nach Zeitplan von selbst, während Sie nicht dabei sind. Sie können es jederzeit auf der Lauf-Seite stoppen. → Das Team startet dann nach Zeitplan von selbst, während Sie nicht dabei sind. Sie können es jederzeit auf der Seite des Laufs stoppen. ("Lauf-Seite" removed)
- `schedule.consent.title`: Unbeaufsichtigte Starts erlauben? → Unbeaufsichtigte Läufe erlauben? (run = Lauf, consistent with the chunk)
- `schedule.subscriptionNote`: Das Projekt läuft über ein Claude-Abo: Vor dem Einschalten des Zeitplans brauchen wir Ihre Zustimmung zu unbeaufsichtigten Starts. → Das Projekt läuft über ein Claude-Abo: Vor dem Einschalten des Zeitplans brauchen wir Ihre Zustimmung zu unbeaufsichtigten Läufen. (run = Lauf)
- `schedule.consent.tick`: Ich verstehe das Risiko und erlaube Starts nach Zeitplan mit meinem Abo. → Ich verstehe das Risiko und erlaube geplante Läufe mit meinem Abo. (run = Lauf)

## Open questions

1. «Urteil» for verdict (gate.verdicts.*): kept per glossary; «Votum»/«Bewertung» would read more natural for a review verdict. Owner/native call.
2. gate.switch.window.title «Beobachtungsfenster» (19 vs 13 chars, 146%) with «Fenster bestanden / nicht bestanden»: kept to match ru «Окно наблюдения»; could become «Schattenfenster».
3. «Gemergt» / «mergen» kept per glossary; «zusammengeführt» would be more formal German.
4. run.state.failed «Fehler» and gate.ci.fail «CI-Fehler» shortened for chips; «Fehlgeschlagen» is the more precise term if width allows.
5. GitHub UI labels quoted untranslated (Review request, Accept new permissions, Configure environment, …) assume the customer's GitHub is in English; confirm.
