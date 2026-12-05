# Glossary (#782)

One row per product term; every language keeps one translation per term across the whole catalogue. The reference is
Russian; where ru keeps an English loanword (раннер, спринт, PM, go/no-go, GitHub), the target language keeps the
matching loanword too, in its own spelling. Register is formal address (see `README.md`).

| Term (ru) | en | uk |
|---|---|---|
| Ждут вас (the needs-you list) | Needs you | Чекають на вас |
| Прогон (a team run) | Run / Team run | Запуск / Запуск команди |
| Раннер | Runner | Раннер |
| Проект | Project | Проєкт |
| Спринт | Sprint (`Sprint NN` in titles stays) | Спринт |
| Доска | Board | Дошка |
| Артефакты | Artifacts | Артефакти |
| Уведомления | Notices | Сповіщення |
| Настройки | Settings | Налаштування |
| Команда (the agent team) | Team | Команда |
| Задача | Task | Завдання |
| Гейт | Gate | Гейт |
| Вердикт | Verdict | Вердикт |
| Бюджет | Budget | Бюджет |
| Пауза / на паузе | Paused | Пауза / на паузі |
| Одобрить / одобрено | Approve / approved | Схвалити / схвалено |
| Ответ владельца | Owner's answer | Відповідь власника |
| Окружение | Environment | Середовище |
| Журнал прогонов | Run log | Журнал запусків |
| Сессия (login session) | Session | Сесія |
| Бэклог | Backlog | Беклог |
| Демо (the sprint demo) | Demo | Демо |
| Ревью | Review | Рев’ю |
| Пул-реквест | Pull request (PR) | PR (the abbreviation; «пул-реквест» only where ru spells it out) |
| Установить | Install | Встановити |
| Отключить (a connection) | Disconnect | Від’єднати |
| Гейт в режиме shadow | Gate, shadow mode | Гейт, тіньовий режим |

## German (de)

Formal «Sie» (capitalised), never «du». Keep UI strings short: German runs ~30 % longer than English, so prefer the
short synonym, split a long compound with a hyphen only where the reference text already has one, and never turn a
button label into a sentence. Nouns are capitalised; decimal and date formats come from `Intl`, not the copy.

| ru | en | de |
|---|---|---|
| Ждут вас | Needs you | Wartet auf Sie |
| Прогон | Run | Lauf (Pl. Läufe) |
| Прогон команды | Team run | Teamlauf |
| Раннер | Runner | Runner |
| Проект | Project | Projekt |
| Спринт | Sprint | Sprint |
| Доска | Board | Board |
| Артефакты | Artifacts | Artefakte |
| Уведомления | Notices | Hinweise |
| Настройки | Settings | Einstellungen |
| Команда | Team | Team |
| Задача | Task | Aufgabe |
| Гейт | Gate | Gate |
| Вердикт | Verdict | Urteil |
| Бюджет | Budget | Budget |
| Пауза | Paused | pausiert / Pause |
| Одобрить / одобрено | Approve / approved | Freigeben / freigegeben |
| Ответ владельца | Owner's answer | Antwort des Inhabers |
| Окружение | Environment | Umgebung |
| Журнал прогонов | Run log | Lauf-Protokoll |
| Сессия | Session | Sitzung |
| Бэклог | Backlog | Backlog |
| Демо | Demo | Demo |
| Ревью | Review | Review |
| Пул-реквест | Pull request | PR |
| Установить | Install | Installieren |
| Отключить | Disconnect | Trennen |
| Гейт в режиме shadow | Gate, shadow mode | Gate, Schattenmodus |
| Владелец | Owner | Inhaber |
| Рутина (Claude Code) | Routine | Routine |

### German: decided after the first pass (one term per concept across all chunks)

| Concept | de |
|---|---|
| Approve (Утвердить/Одобрить) | Freigeben / freigegeben; reject = Ablehnen |
| Go / no-go receipt | „Go erteilt“ / „Verschoben“; the button group „Release freigeben“ / „Zurückhalten“ |
| Notices (the list) / push notifications | Hinweise / Push-Mitteilungen |
| Snooze | Stummschalten |
| Run now (Запустить сейчас) | Jetzt starten |
| Freeze (заморозка до демо) | Freeze (loanword everywhere, incl. the plan hint) |
| Chore (kind) | Wartung |
| Tier / complexity (Сложность) | Aufwand |
| Mockups / designs | Entwürfe (the viewer tab «Картинки» = Bilder) |
| Burn cap mode (Добор задач) | use exactly the label of `teamConfig.rules.caps.burn` everywhere it is quoted |
| Quoted UI labels | a label quoted inside another string must equal the label in its own key („Wartet auf Sie“, „Für diesen Monat fortsetzen“, …) |
| Run (job kind) | Job (the product's technical word); Lauf only for a team run |
| Merged (PR state) | Gemergt |
| Graph node labels (`teamGraph.node.queue`, `.security`) | «Queue», «Security» as loanwords like QA/PM/Review/Merge: «Warteschlange»/«Sicherheit» wrapped to 2–3 lines in the narrow nodes on the Mac |

## Spanish (es)

Formal «usted» (never «tú»/«vos»), neutral Latin-American/European Spanish with no regionalisms: a customer's computer is «su máquina» (or «este Mac», «su servidor»): «equipo» is reserved for Team; never «ordenador» or «computadora». Inverted question/exclamation marks, sentence-case headings, lower-case months and weekdays, «€/$» formatting by `Intl`. Spanish runs ~20–25 % longer than English: prefer the short synonym; buttons are infinitives («Guardar»), never a sentence.

| ru | en | es |
|---|---|---|
| Ждут вас | Needs you | Esperan su respuesta |
| Прогон | Run | Ejecución (pl. ejecuciones) |
| Прогон команды | Team run | Ejecución del equipo |
| Раннер | Runner | Runner |
| Проект | Project | Proyecto |
| Спринт | Sprint | Sprint |
| Доска | Board | Tablero |
| Артефакты | Artifacts | Artefactos |
| Уведомления | Notices | Avisos |
| Настройки | Settings | Configuración |
| Команда | Team | Equipo |
| Задача | Task | Tarea |
| Задание (job) | Job | Job (loanword, as «Job» in de) |
| Гейт | Gate | Gate |
| Вердикт | Verdict | Veredicto |
| Бюджет | Budget | Presupuesto |
| Пауза | Paused | En pausa |
| Одобрить | Approve | Aprobar / aprobado; reject = Rechazar |
| Ответ владельца | Owner's answer | Respuesta del propietario |
| Владелец | Owner | Propietario |
| Окружение | Environment | Entorno |
| Журнал прогонов | Run log | Registro de ejecuciones |
| Сессия | Session | Sesión |
| Бэклог | Backlog | Backlog |
| Демо | Demo | Demo |
| Ревью | Review | Revisión |
| Пул-реквест | Pull request | PR |
| Установить | Install | Instalar |
| Отключить | Disconnect | Desconectar |
| Гейт в режиме shadow | Gate, shadow mode | Gate, modo sombra |
| Отложить (snooze) | Snooze | Silenciar |
| Запустить сейчас | Run now | Ejecutar ahora |
| Заморозка | Freeze | Freeze (loanword) |
| Chore (kind) | Chore | Mantenimiento |
| Сложность (tier) | Tier | Complejidad (model effort is «Esfuerzo») |
| Слит (PR state) | Merged | Fusionado |
| Рутина (Claude Code) | Routine | Rutina |
| Операторские настройки | Operator | Operador |

Plurals: Spanish has `one` and `other`; the catalogue keeps four keys: singular in `one`, the same plural text in `few`, `many` and `other`. Language names are shown by their own name in every catalogue («Español»).

### Spanish: decided after the first pass (one term per concept across all chunks)

| Concept | es |
|---|---|
| Approve / approved (Утвердить, Одобрить, Согласовать) | Aprobar / aprobado; reject = Rechazar (never «Acordar») |
| Gate outcome passed / not passed | «Superado» / «No superado» (distinct from the verdict «Aprobado») |
| Tier / complexity (Сложность, `item.tier`) | Complejidad (levels ligero / medio / alto) |
| Model effort (Усилие) | Esfuerzo |
| Review / revision of a config | Revisión (code review) / Versión (config revision) |
| Notices list / push notifications | Avisos / notificaciones push |
| Release | lanzamiento |
| Done (board column) | Hecho |
| Burn cap mode (`teamConfig.rules.caps.burn`) | «Consumir backlog» (canonical; quote it exactly) |
| Preset / override | Preajuste / excepción |
| Graph nodes (`teamGraph.node.*`) | Cola, Seguridad, Revisión, Merge, QA, PM (short words that fit the narrow nodes) |
| Quoted UI labels | a label quoted inside another string must equal the label in its own key («Ejecutar ahora», «Esperan su respuesta», «Reanudar este mes», «Todos los proyectos de la cuenta», …) |
| Time of day | write the clock time with `{{time}}` as «a las {{time}}» only where it is a time; for 1:xx the app's format is 24 h, so «a las» is fine |
| Loanwords in running text (Runner, Job, Sprint, Backlog, Demo, Gate, Freeze) | lower-case mid-sentence (Spanish orthography), capital only at the start of a sentence/label and in proper names («Sprint 01») |
| Customer's computer / machine | máquina («su máquina», «este Mac», «su servidor»); «equipo» only for Team |
