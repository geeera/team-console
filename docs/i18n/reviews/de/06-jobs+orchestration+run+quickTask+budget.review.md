# Review 06-jobs+orchestration+run+quickTask+budget (de)

Keys: 298
Fixes: 68

## Fixes

Reasons: job renamed to Job (glossary: job = Job, Aufgabe = task only); Queue wording shortened; Sie/fidelity/length fixes as noted per group.

- jobs.kind.burn: Burn-down → Aufholen
- jobs.state.queued: In Warteschlange → Eingereiht
- jobs.event.started: Start → Gestartet
- jobs.event.paused: Pause → Pausiert
- jobs.card.queuedAt: In Warteschlange seit → Eingereiht
- jobs.card.events: Ereignisse der Aufgabe → Job-Ereignisse
- jobs.view.title: Team-Aufgaben → Team-Jobs
- jobs.view.current: Aktuell und in der Warteschlange → Aktuell und wartend
- jobs.view.recent: Letzte Aufgaben → Letzte Jobs
- jobs.view.loading: Aufgaben werden geladen … → Jobs werden geladen …
- jobs.view.emptyHint: Starten Sie eine Aufgabe mit „Starten“ – der Runner übernimmt sie bei der nächsten Abfrage. → Starten Sie einen Job mit „Starten“ – der Runner übernimmt ihn bei der nächsten Abfrage.
- jobs.view.recentEmpty: Noch keine abgeschlossenen Aufgaben → Noch keine abgeschlossenen Jobs
- jobs.view.errorTitle: Aufgaben konnten nicht geladen werden → Jobs konnten nicht geladen werden
- jobs.view.forbiddenTitle: Die Aufgaben des Projekts sind für Sie nicht sichtbar → Jobs des Projekts für Sie nicht sichtbar
- jobs.view.emptyHintMember: Hier erscheinen Aufgaben, die der Kontoinhaber startet. → Hier erscheinen Jobs, die der Kontoinhaber startet.
- jobs.runNow.queued: {{kind}}: in die Warteschlange gestellt. → {{kind}}: eingereiht.
- jobs.runNow.hint: Review und PM-Chat starten an ihrem Ort: im Pull Request und im Bereich „Chat“. → Review und PM-Chat starten Sie direkt dort: im Pull Request und im Bereich „Chat“.
- jobs.runNow.queuedWaiting: {{kind}}: in der Warteschlange. Beginnt, sobald der Runner zurück ist. → {{kind}}: eingereiht. Beginnt, sobald der Runner wieder verbunden ist.
- jobs.tile.queued: In Warteschlange: {{n}} → Eingereiht: {{n}}
- jobs.tile.failed: Fehlgeschlagen: {{kind}} → Fehlschlag: {{kind}}
- jobs.tile.none: Keine Läufe → Keine Jobs
- jobs.err.forbidden: Nur der Kontoinhaber kann Aufgaben starten. Es wurde nichts gestartet. → Nur der Kontoinhaber kann Jobs starten. Es wurde nichts gestartet.
- jobs.err.exists: Eine Aufgabe dieser Art ist bereits in der Warteschlange oder läuft. Bitte warten Sie, bis sie beendet ist. → Ein Job dieser Art ist bereits eingereiht oder läuft. Bitte warten Sie, bis er beendet ist.
- jobs.err.timeout: Die Konsole hat nicht rechtzeitig geantwortet. Aktualisieren Sie die Liste: Die Aufgabe wurde möglicherweise eingereiht. → Die Konsole hat nicht rechtzeitig geantwortet. Aktualisieren Sie die Liste: Der Job wurde möglicherweise eingereiht.
- jobs.err.sessionExpired: Die Sitzung ist abgelaufen. Bitte melden Sie sich erneut an. → Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.
- jobs.err.kindNotAllowed: Eine Aufgabe dieser Art lässt sich hier nicht starten, solange das Projekt Aufgaben in GitHub Issues führt. Es wurde nichts gestartet. → Ein Job dieser Art lässt sich hier nicht starten, solange das Projekt seine Aufgaben in GitHub Issues führt. Es wurde nichts gestartet.
- jobs.availability.offlineOwner: Die Aufgabe wird eingereiht und beginnt, sobald der Runner wieder verbunden ist. → Der Job wird eingereiht und beginnt, sobald der Runner wieder verbunden ist.
- jobs.availability.offlineMember: Aufgaben beginnen, sobald er wieder verbunden ist. → Jobs beginnen, sobald er wieder verbunden ist.
- jobs.availability.pausedUntil.usage-limit: Runner pausiert bis {{time}} – Nutzungslimit. → Der Runner pausiert bis {{time}} – Nutzungslimit.
- jobs.availability.pausedUntil.rate-limit: Runner pausiert bis {{time}} – Ratenlimit. → Der Runner pausiert bis {{time}} – Ratenlimit.
- jobs.availability.pausedUntil.manual: Runner pausiert bis {{time}}. → Der Runner pausiert bis {{time}}.
- jobs.availability.pausedOwner: Bis dahin wartet die Aufgabe in der Warteschlange. → Bis dahin wartet der Job in der Warteschlange.
- jobs.availability.pausedMember: Aufgaben beginnen, sobald die Pause endet. → Jobs beginnen, sobald die Pause endet.
- jobs.none.owner: Kein Runner des Kontos bedient {{project}}, daher lässt sich die Aufgabe noch nicht starten. Fügen Sie das Projekt zur Liste des Runners hinzu oder verbinden Sie einen neuen Runner. → Kein Runner des Kontos bedient {{project}}, daher lässt sich noch kein Job starten. Fügen Sie das Projekt zur Liste eines Runners hinzu oder verbinden Sie einen neuen Runner.
- jobs.none.why: Warum ist das so? → Warum?
- jobs.member.line: Aufgaben kann der Kontoinhaber starten. → Jobs kann nur der Kontoinhaber starten.
- jobs.member.lineNamed: Aufgaben kann der Kontoinhaber starten – {{owners}}. → Jobs kann nur der Kontoinhaber starten – {{owners}}.
- orchestration.state.stopping: Das Team stoppt nach der aktuellen Aufgabe → Das Team stoppt nach dem aktuellen Job
- orchestration.outcome.startedWaiting: Team gestartet: Der erste Schritt beginnt, sobald der Runner zurück ist. → Team gestartet: Der erste Schritt beginnt, sobald der Runner wieder verbunden ist.
- orchestration.outcome.stopped: Team gestoppt, seine Aufgaben wurden abgebrochen. → Team gestoppt, seine Jobs wurden abgebrochen.
- orchestration.confirm.message: Der aktuelle Schritt und alle Aufgaben dieses Laufs werden abgebrochen – in der Regel innerhalb einer Minute. → Der aktuelle Schritt und alle Jobs dieses Laufs werden abgebrochen – in der Regel innerhalb einer Minute.
- orchestration.confirm.graceful: Aktuelle Aufgabe beenden → Aktuellen Job beenden
- orchestration.confirm.gracefulNote: Aktuelle Aufgabe beenden – es wird nichts Neues begonnen, die laufende Aufgabe wird zu Ende geführt. → Aktuellen Job beenden – es beginnt nichts Neues, der laufende Job wird zu Ende geführt.
- orchestration.err.paused: Die Entwicklung ist pausiert. Heben Sie die Pause auf und starten Sie dann das Team. → Die Entwicklung ist pausiert – setzen Sie sie fort und starten Sie dann das Team.
- orchestration.err.exists: Es läuft gerade eine andere Orchestrator-Aufgabe, zum Beispiel ein Slot, der mit „Starten“ gestartet wurde. Bitte warten Sie, bis sie beendet ist. → Es läuft bereits ein anderer Orchestrator-Job, zum Beispiel ein mit „Starten“ gestarteter Slot. Bitte warten Sie, bis er beendet ist.
- orchestration.err.sessionExpired: Die Sitzung ist abgelaufen. Bitte melden Sie sich erneut an. → Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.
- run.state.startingOffline: Der erste Schritt beginnt, sobald der Runner zurück ist. → Der erste Schritt beginnt, sobald der Runner wieder verbunden ist.
- run.state.children: Die Entwickler arbeiten: {{running}} in Arbeit, {{queued}} in der Warteschlange, {{finished}} fertig. → Die Entwickler arbeiten: {{running}} in Arbeit, {{queued}} eingereiht, {{finished}} fertig.
- run.tally.text: {{running}} in Arbeit · {{queued}} in der Warteschlange · {{finished}} fertig · {{failed}} fehlgeschlagen → {{running}} in Arbeit · {{queued}} eingereiht · {{finished}} fertig · {{failed}} fehlgeschlagen
- run.child.noChildren: In diesem Schritt gab es keine Aufgaben. → In diesem Schritt wurden keine Aufgaben erstellt.
- run.leaseLapsed: Der Runner antwortet seit Längerem nicht auf diese Aufgabe. Bleibt es dabei, markiert die Konsole sie als verloren und wiederholt sie. → Der Runner antwortet seit Längerem nicht auf diesen Job. Bleibt das so, markiert die Konsole ihn als verloren und wiederholt ihn.
- quickTask.textHint: Gehen unverändert und ohne Formatierung in die Aufgabe. → Geht unverändert und ohne Formatierung in die Aufgabe.
- quickTask.kindHint.bug: Bug – etwas funktioniert nicht so, wie es soll. → Fehler – etwas funktioniert nicht, wie es soll.
- quickTask.kindHint.chore: Chore – Wartung: Abhängigkeiten, Build, Aufräumen. → Wartung: Abhängigkeiten, Build, Aufräumen.
- quickTask.sprint.frozenNoDate: {{sprint}} ist eingefroren: Es werden keine neuen Aufgaben mehr aufgenommen. → {{sprint}} ist im Freeze: Es werden keine neuen Aufgaben mehr aufgenommen.
- quickTask.sprint.backlogHint: Ohne Sprint: bleibt ein Vorschlag, in der Demo entscheiden Sie, ob sie aufgenommen wird. → Ohne Sprint: Die Aufgabe bleibt ein Vorschlag; in der Demo entscheiden Sie, ob sie aufgenommen wird.
- quickTask.field.other: Formularfelder → Formularfeld
- quickTask.err.frozen.message: Die Aufgabe wurde nicht erstellt, Ihr Text ist noch da. Wählen Sie einen anderen Sprint – wir senden sie sofort. → Die Aufgabe wurde nicht erstellt, Ihr Text bleibt erhalten. Wählen Sie einen anderen Sprint – die Aufgabe wird sofort gesendet.
- quickTask.err.sprintGone.title: Dieser Sprint wurde geschlossen oder existiert nicht mehr → Sprint geschlossen oder entfernt
- quickTask.err.sprintGone.message: Die Aufgabe wurde nicht erstellt, Ihr Text ist noch da. Die Sprint-Liste wurde aktualisiert – wählen Sie erneut. → Die Aufgabe wurde nicht erstellt, Ihr Text bleibt erhalten. Die Sprint-Liste wurde aktualisiert – wählen Sie erneut.
- quickTask.err.invalid.message: Die Konsole hat das Feld „{{field}}“ nicht akzeptiert. Korrigieren Sie es und senden Sie erneut. → Die Konsole hat „{{field}}“ nicht akzeptiert. Korrigieren Sie die Eingabe und senden Sie erneut.
- quickTask.err.notFound.title: Das Projekt {{name}} gibt es in der Konsole nicht mehr → {{name}} ist nicht mehr in der Konsole
- quickTask.err.notFound.message: Wählen Sie ein anderes Projekt – Ihr Text ist gespeichert. → Wählen Sie ein anderes Projekt – Ihr Text bleibt erhalten.
- quickTask.err.forbidden.message: Diese Sitzung ist nicht im Namen des Inhabers angemeldet. Es wurde nichts erstellt. → Diese Sitzung ist nicht als Inhaber angemeldet. Es wurde nichts erstellt.
- budget.stop.body: Das Team hat angehalten: {{spent}} von {{budget}} für {{month}} verbraucht (Schätzung von Claude Code). Laufende Aufgaben wurden beendet, neue beginnen nicht. → Das Team ist gestoppt: {{spent}} von {{budget}} für {{month}} verbraucht (Schätzung von Claude Code). Laufende Jobs wurden abgeschlossen; es beginnt nichts Neues.
- budget.raise.invalid: Geben Sie eine ganze Dollarzahl von {{min}} bis {{max}} ein. → Geben Sie einen ganzen Dollarbetrag von {{min}} bis {{max}} ein.
- budget.overshoot: Eine Überschreitung ist auf die bereits laufenden Aufgaben begrenzt: Jede kann bis zu ihrem Minutenlimit arbeiten. Der Betrag hier ist eine Untergrenze; das harte Limit ist das Limit des Anthropic-Workspace. → Eine Überschreitung ist auf die bereits laufenden Jobs begrenzt: Jeder darf bis zu seinem Minutenlimit laufen. Der Betrag hier ist eine Untergrenze; das harte Limit ist das Limit Ihres Anthropic-Workspace.
- budget.error.stale: Die Teameinstellungen wurden gerade geändert. Versuchen Sie es erneut – es wird auf die neue Version angewendet. → Die Teameinstellungen wurden gerade geändert. Versuchen Sie es erneut, um die neue Version zu überschreiben.

## Open questions
1. jobs.kind.burn aligned to 07 `teamConfig.rules.caps.burn` = «Aufholen» (en witness there says «Burn», here «Burn-down»; «Aufholen» is a weak rendering of ru «Добор задач»). Recheck after 07 review.
2. Glossary line «Run (job kind) → Job» read as: every en «job» → «Job» (ru «задача»). Confirm owner agrees, since ru uses «задача» for both job and task.
3. jobs.none.d3* quote „Alle Projekte des Kontos“ must equal the runners-chunk (05) label; no de file for 05 yet.
4. quickTask.sprint.current/next «In den aktuellen/nächsten» assume the following noun «Sprint» is implied; native check.
5. orchestration «item» rendered as «Aufgabe» (itemNotWorkable, step.next.blocked); confirm vs a «Eintrag» term elsewhere.
