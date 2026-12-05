# Review 07-teamConfig (de)

Keys: 271 (270 reference + language.de). Fixes: 82.

## Fixes
- teamConfig.section.preset: Paket → Set
- teamConfig.field.preset: Paket → Set
- teamConfig.common.retry: Erneut versuchen → Wiederholen
- teamConfig.load.title: Teameinstellungen werden geladen → Team wird geladen
- teamConfig.load.slow: Teameinstellungen werden noch geladen → Team wird noch geladen
- teamConfig.load.failTitle: Teameinstellungen konnten nicht geladen werden → Team nicht geladen
- teamConfig.load.fail: Die Einstellungen auf dem Server sind in Ordnung. Prüfen Sie Ihr Netzwerk und versuchen Sie es erneut. → Die Einstellungen auf dem Server sind intakt. Prüfen Sie das Netz und versuchen Sie es erneut.
- teamConfig.preset.line.one: Paket: {{preset}} + {{n}} Änderung → Set: {{preset}} + {{n}} Anpassung
- teamConfig.preset.line.few: Paket: {{preset}} + {{n}} Änderungen → Set: {{preset}} + {{n}} Anpassungen
- teamConfig.preset.line.many: Paket: {{preset}} + {{n}} Änderungen → Set: {{preset}} + {{n}} Anpassungen
- teamConfig.preset.line.other: Paket: {{preset}} + {{n}} Änderungen → Set: {{preset}} + {{n}} Anpassungen
- teamConfig.preset.lineNone: Paket: {{preset}} → Set: {{preset}}
- teamConfig.preset.reset: Paket „{{preset}}“ wiederherstellen → Zurück auf {{preset}}
- teamConfig.preset.resetDone: Die eigenen Rolleneinstellungen wurden auf das Paket „{{preset}}“ zurückgesetzt. Das ist ein Entwurf, bis Sie speichern. → Die Rollenanpassungen wurden auf „{{preset}}“ zurückgesetzt. Das ist ein Entwurf, bis Sie speichern.
- teamConfig.preset.confirmTitle: Zum Paket „{{preset}}“ wechseln? → Zum Set „{{preset}}“ wechseln?
- teamConfig.preset.confirmModels: Es ändern sich {{n}} Modelle. Das ist ein Entwurf, bis Sie speichern. → Geänderte Modelle: {{n}}. Das ist ein Entwurf, bis Sie speichern.
- teamConfig.preset.confirmOverrides: Auch die eigenen Rolleneinstellungen ({{n}}) werden zurückgesetzt. → Ihre Rollenanpassungen ({{n}}) werden ebenfalls zurückgesetzt.
- teamConfig.preset.confirmOk: Paket wählen → Set wählen
- teamConfig.preset.hint.economy: Sonnet 5 für fast alle; Opus 5.5 für Architekt, schwierige Aufgaben und Sicherheit. → Sonnet 5 für fast alle; Opus 5.5 für Architekt, schwere Aufgaben und Sicherheit.
- teamConfig.preset.hint.recommended: Das Team wie bisher: Fable 5.1 für Architektur und schwierige Aufgaben, Opus 5.5 für die leitenden Rollen. → Das Team wie bisher: Fable 5.1 für Architektur und schwere Aufgaben, Opus 5.5 für die leitenden Rollen.
- teamConfig.role.name.dev-heavy: Entwickler, schwierige Aufgaben → Entwickler, schwere Aufgaben
- teamConfig.role.name.scribe: Protokollführer → Sekretär
- teamConfig.role.security: Wird durch die Sicherheitsprüfung entschieden und ist nicht konfigurierbar. → Wird von der Sicherheitsprüfung bestimmt; nicht einstellbar.
- teamConfig.role.off: Deaktiviert: Für sie werden keine Aufgaben erstellt. → Aus: Für sie werden keine Jobs erstellt.
- teamConfig.role.override: Eigene Einstellung → Angepasst
- teamConfig.role.reset: Zurücksetzen → Reset
- teamConfig.role.resetAria: Für die Rolle „{{role}}“ die Werte des Pakets wiederherstellen → {{role}} auf das Set zurücksetzen
- teamConfig.role.limitsAria: {{role}}: Limits pro Aufgabe → {{role}}: Limits pro Job
- teamConfig.picker.inPreset: im Paket „{{preset}}“ → in {{preset}}
- teamConfig.picker.effort: Aufwand → Denktiefe
- teamConfig.picker.effortHint: Wie lange das Modell vor der Antwort nachdenkt. Folgt dem Modell, solange Sie nichts ändern. → Wie gründlich das Modell vor der Antwort nachdenkt. Folgt dem Modell, solange Sie nichts ändern.
- teamConfig.limits.minutes: Minuten pro Aufgabe → Minuten pro Job
- teamConfig.limits.turns: Schritte pro Aufgabe → Schritte pro Job
- teamConfig.limits.parallel: Parallele Aufgaben → Parallele Jobs
- teamConfig.limits.budgetHelp: Eine Schätzung auf Basis der Daten von Claude Code, kein hartes Limit. Ein hartes Limit legen Sie im Anthropic-Arbeitsbereich fest. → Eine Schätzung auf Basis von Claude Code, kein hartes Limit. Das harte Limit setzen Sie im Anthropic-Arbeitsbereich.
- teamConfig.limits.budgetRange: Geben Sie eine ganze Dollarzahl von {{min}} bis {{max}} ein oder lassen Sie das Feld leer. → Geben Sie ganze Dollar von {{min}} bis {{max}} ein oder lassen Sie das Feld leer.
- teamConfig.limits.suggest: Für das Paket „{{preset}}“ empfehlen wir {{usd}} pro Monat. → Für das Set „{{preset}}“ empfehlen wir {{usd}} pro Monat.
- teamConfig.limits.overshoot: Laufende Aufgaben können das Budget überschreiten: Jede läuft bis zu ihrem Minutenlimit. → Laufende Jobs können das Budget überschreiten: Jeder läuft bis zu seinem Minutenlimit.
- teamConfig.access.risk: Automatische Läufe ohne Aufsicht mit einem Privatkunden-Abo verstoßen auf Ihr eigenes Risiko gegen die Bedingungen von Anthropic. Die Konsole sieht Ihre Anmeldung nicht und speichert sie nicht. → Automatische Läufe ohne Aufsicht mit einem Privatkunden-Abo verstoßen gegen die Bedingungen von Anthropic, auf Ihr eigenes Risiko. Die Konsole sieht Ihre Anmeldung nicht und speichert sie nicht.
- teamConfig.access.blocked: Ein Cloud-Runner kann mit dem Projekt arbeiten. Ändern Sie zuerst die Runner-Einstellungen. → Ein Cloud-Runner hat Zugriff auf dieses Projekt. Ändern Sie zuerst die Runner.
- teamConfig.access.levers: Mit einem Abo werden die Kostenhebel deaktiviert: Prompt-Caching und die Auswahl dessen, was der Reviewer liest, funktionieren nur mit einem API-Schlüssel. → Mit einem Abo werden die Sparoptionen deaktiviert: Prompt-Caching und die Auswahl dessen, was der Reviewer liest, funktionieren nur mit einem API-Schlüssel.
- teamConfig.access.understandMissing: Bestätigen Sie, dass Sie das Risiko verstehen, sonst lässt sich das Abo nicht wählen. → Bestätigen Sie das Risiko, um das Abo zu wählen.
- teamConfig.rules.paths.add: Pfad hinzufügen → Hinzufügen
- teamConfig.rules.caps.burn: Aufholen → Abarbeiten
- teamConfig.rules.cost.subOnly: Funktioniert nur mit API-Schlüssel: Mit einem Abo sind die Kostenhebel aus. → Nur mit API-Schlüssel: Mit einem Abo sind die Sparoptionen aus.
- teamConfig.rules.cost.batchReason: Der Batch-Modus eignet sich für Einzelanfragen, aber jede Teamaufgabe ist eine Agentenschleife. Wird nicht angewendet. → Die Batch-API eignet sich für Einzelanfragen, aber jeder Job im Team ist eine Agentenschleife. Wird nicht angewendet.
- teamConfig.rules.cost.batchStatus: nicht unterstützt → nicht nutzbar
- teamConfig.rules.cost.context.diff: Änderungen und Kriterien → Diff und Kriterien
- teamConfig.field.role.effort: Aufwand → Denktiefe
- teamConfig.field.role.max_minutes: Minuten pro Aufgabe → Minuten pro Job
- teamConfig.field.role.max_turns: Schritte pro Aufgabe → Schritte pro Job
- teamConfig.field.role.max_parallel: Parallele Aufgaben → Parallele Jobs
- teamConfig.field.gates.max_rework_rounds: Überarbeitungsrunden → Korrekturrunden
- teamConfig.field.cost.batch_api: Batch-Modus (Batch API) → Batch-API
- teamConfig.value.on: aktiv → an
- teamConfig.value.off: deaktiviert → aus
- teamConfig.bar.label: Ungespeicherte Änderungen → Nicht gespeichert
- teamConfig.bar.discard: Änderungen verwerfen → Verwerfen
- teamConfig.bar.offline: Kein Netz: Senden nicht möglich. → Offline: kein Senden
- teamConfig.review.field: Einstellung → Option
- teamConfig.review.saving: Wird gespeichert … → Speichern …
- teamConfig.review.applies: Gilt ab der nächsten Aufgabe; laufende Aufgaben arbeiten mit der alten Einstellung weiter. → Gilt ab dem nächsten Job; laufende Jobs behalten die alte Einstellung.
- teamConfig.review.failed: Speichern fehlgeschlagen. Ihre Änderungen sind noch hier. → Speichern fehlgeschlagen. Ihre Änderungen sind noch da.
- teamConfig.conflict.keep: Meine Änderungen oben behalten → Meine Änderungen behalten
- teamConfig.conflict.noChanges: Die Revision enthält keine Änderungen gegenüber dem, was Sie geöffnet hatten. → Die Revision ändert nichts, woran Sie arbeiten.
- teamConfig.conflict.mergedTitle: Revision {{n}} wurde geladen, Ihre Änderungen liegen obenauf. → Revision {{n}} geladen, Ihre Änderungen liegen obenauf.
- teamConfig.conflict.mergedClean: Revision {{n}} wurde geladen, Ihre Änderungen liegen obenauf. Prüfen und speichern Sie. → Revision {{n}} geladen, Ihre Änderungen liegen obenauf. Prüfen und speichern Sie.
- teamConfig.conflict.mine: Meins: {{value}} → Mein Wert: {{value}}
- teamConfig.readOnly: Die Teamzusammensetzung kann nur der Projektinhaber ändern. → Die Teameinstellungen kann nur der Projektinhaber ändern.
- teamConfig.offline: Kein Netz. Ihre Änderungen bleiben hier erhalten, können aber nicht gesendet werden. → Sie sind offline. Änderungen bleiben hier erhalten, lassen sich aber nicht speichern.
- teamConfig.history.title: Änderungsverlauf → Verlauf
- teamConfig.history.failedTitle: Verlauf konnte nicht geladen werden → Verlauf nicht geladen
- teamConfig.history.revisionFailed: Revision {{n}} konnte nicht geladen werden → Revision {{n}} nicht geladen
- teamConfig.history.showRaw: JSON anzeigen → JSON zeigen
- teamConfig.history.hideRaw: JSON ausblenden → JSON verbergen
- teamConfig.history.useAsDraft: Als Entwurf übernehmen → Übernehmen
- teamConfig.history.added: hinzugefügt: {{value}} → ergänzt: {{value}}
- teamConfig.import.failedTitle: project.yml konnte nicht gelesen werden → project.yml nicht lesbar
- teamConfig.import.failed.forbidden: Der Import ist nur für den Projektinhaber verfügbar. → Nur der Projektinhaber kann importieren.
- teamConfig.import.same: Die Datei stimmt mit Ihren Einstellungen überein. → Die Datei entspricht Ihren Einstellungen.
- teamConfig.import.ignored: Nicht übernommen → Ignoriert
- teamConfig.budget.title: Budget aufgebraucht → Budget erschöpft

## Decisions
- caps.burn final label: «Abarbeiten» (also proposed for chunk 06 jobs.kind.burn, currently «Aufholen»).
- Preset = «Set» (ru «Набор»); «Paket» dropped (clashes with batch). Overrides = «Anpassung/Angepasst».
- Cost levers = «Sparoptionen». Effort = «Denktiefe» (distinct from item.tier «Aufwand»). Scribe = «Sekretär» (ru «Секретарь»).
- en «job» = «Job» per glossary (not «Aufgabe»); «tasks» stay «Aufgaben». Reset button «Reset» for length.

## Open questions
1. caps.burn «Abarbeiten» vs loanword «Burn» (parallel to «Freeze»): owner should confirm what the mode does.
2. «Denktiefe» is ~150% of «Effort»; accept or use loanword «Effort».
3. field.config/body «Teameinstellungen» is 170% of en; kept for term consistency (alternative «Team-Setup»).
4. preset.max «Maximal» (7 chars) kept over «Max».
5. Native check of «Sekretär» and «Set» as UI terms.
