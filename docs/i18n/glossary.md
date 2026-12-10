# Glossary (#782)

One row per product term; every language keeps one translation per term across the whole catalogue. The reference is
Russian; where ru keeps an English loanword (раннер, спринт, PM, go/no-go, GitHub), the target language keeps the
matching loanword too, in its own spelling. Register is formal address (see `README.md`).

| Term (ru) | en | uk |
|---|---|---|
| Ждут вас (the needs-you list) | Needs you | Чекають вас |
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
| До цели (the goal screen, #1324) | Goal | До мети |
| Эпик | Epic | Епік |
| Что мешает | What is in the way | Що заважає |
| Расхождения | Mismatches | Розбіжності |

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
| До цели | Goal | Ziel |
| Эпик | Epic | Epic |
| Что мешает | What is in the way | Was im Weg steht |
| Расхождения | Mismatches | Abweichungen |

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
| Ждут вас | Needs you | Pendientes (short: the phone top bar is narrow) |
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
| До цели | Goal | Meta |
| Эпик | Epic | Epic |
| Что мешает | What is in the way | Qué bloquea |
| Расхождения | Mismatches | Discrepancias |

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
| Quoted UI labels | a label quoted inside another string must equal the label in its own key («Ejecutar ahora», «Pendientes», «Reanudar este mes», «Todos los proyectos de la cuenta», …) |
| Time of day | write the clock time with `{{time}}` as «a las {{time}}» only where it is a time; for 1:xx the app's format is 24 h, so «a las» is fine |
| Loanwords in running text (Runner, Job, Sprint, Backlog, Demo, Gate, Freeze) | lower-case mid-sentence (Spanish orthography), capital only at the start of a sentence/label and in proper names («Sprint 01») |
| Customer's computer / machine | máquina («su máquina», «este Mac», «su servidor»); «equipo» only for Team |

## Polish (pl)

Register for a formal B2B product: no «ty/twój/twoje» (informal) and no «Pan/Pani» in running UI text. Buttons and menu items use the imperative/infinitive-like action verb Polish software uses («Zapisz», «Dodaj», «Zainstaluj»); sentences are impersonal or passive («Nie można uruchomić zespołu», «Wymagana jest odpowiedź», «Zmiana zostanie zapisana»); where the reference addresses «вы/ваш», rephrase impersonally («odpowiedź», not «Twoja odpowiedź»). Sentence case; typographic quotes „…” (the reference's «…» for a quoted UI label becomes „…”); lower-case month and weekday names; dates/numbers come from `Intl`. Polish runs ~10–20 % longer than English: prefer the short synonym, no stacked nouns in buttons/tabs/chips.

| ru | en | pl |
|---|---|---|
| Ждут вас | Needs you | Do odpowiedzi |
| Прогон | Run | Przebieg (pl. przebiegi) |
| Прогон команды | Team run | Przebieg zespołu |
| Раннер | Runner | Runner |
| Проект | Project | Projekt |
| Спринт | Sprint | Sprint |
| Доска | Board | Tablica |
| Артефакты | Artifacts | Artefakty |
| Уведомления (the list) | Notices | Komunikaty |
| Пуши | Push notifications | Powiadomienia push |
| Настройки | Settings | Ustawienia |
| Команда | Team | Zespół |
| Задача | Task | Zadanie |
| Задание (job) | Job | Job (loanword) |
| Гейт | Gate | Gate |
| Вердикт | Verdict | Werdykt |
| Бюджет | Budget | Budżet |
| Пауза | Paused | Wstrzymano / wstrzymany |
| Утвердить / одобрить | Approve | Zatwierdź / zatwierdzone; reject = Odrzuć |
| Владелец | Owner | Właściciel |
| Окружение | Environment | Środowisko |
| Журнал прогонов | Run log | Dziennik przebiegów |
| Сессия | Session | Sesja |
| Бэклог | Backlog | Backlog |
| Демо | Demo | Demo |
| Ревью | Review | Przegląd (code review: «przegląd kodu») |
| Пул-реквест | Pull request | PR |
| Установить | Install | Zainstaluj / zainstalowano |
| Отключить | Disconnect | Rozłącz |
| Гейт в режиме shadow | Gate, shadow mode | Gate, tryb cienia |
| Отложить (snooze) | Snooze | Wycisz |
| Запустить сейчас | Run now | Uruchom teraz |
| Заморозка | Freeze | Freeze (loanword) |
| Chore (kind) | Chore | Utrzymanie |
| Сложность (tier) | Tier / complexity | Złożoność (levels lekki / średni / ciężki) |
| Усилие (model effort) | Effort | Wysiłek |
| Слит (PR state) | Merged | Scalony |
| Рутина (Claude Code) | Routine | Rutyna |
| Оператор | Operator | Operator |
| Компьютер клиента | Customer's computer | komputer |
| Revision (config) | Revision | Wersja |
| Preset / override | Preset / override | Zestaw / wyjątek |
| Burn cap mode (`teamConfig.rules.caps.burn`) | Burn | «Zużycie backlogu» (canonical; quote it exactly) |
| Graph nodes (`teamGraph.node.*`) | | Kolejka, Bezpieczeństwo, Przegląd, Merge, QA, PM — short words that fit narrow nodes; if a label wraps at 3 lines use «Queue»/«Security» as in de |
| До цели | Goal | Cel |
| Эпик | Epic | Epik |
| Что мешает | What is in the way | Co przeszkadza |
| Расхождения | Mismatches | Rozbieżności |

Plurals: Polish has four real categories, like Russian: `one` (1), `few` (2–4, 22–24, …), `many` (0, 5–21, 25–31, …), `other` (fractions: genitive singular). All four keys carry the form their CLDR category needs.
Language names are shown by their own name in every catalogue («Polski»).

### Polish: decided after the first pass (one term per concept across all chunks)

| Concept | pl |
|---|---|
| Loanwords in running text (runner, job, sprint, backlog, demo, gate, freeze, merge) | lower-case and declined mid-sentence («runnera», «joby», «w sprincie», «do backlogu»); capital only at the start of a sentence/label and in proper names («Sprint 01») |
| Approve / reject | Zatwierdź / zatwierdzono; Odrzuć / odrzucono |
| Gate outcome passed / not passed | Zaliczono / Nie zaliczono (distinct from the verdict «Zatwierdzono») |
| Tier / complexity | Złożoność (lekki / średni / ciężki); model effort = Wysiłek (niski / średni / wysoki) |
| Revision (config) | Wersja |
| Notices list / push notifications | Komunikaty / powiadomienia push; «Powiadomienia» only as Apple's system settings name |
| Release; go / no-go | wydanie; Wypuść / Wstrzymaj |
| Done (board column) | Gotowe |
| Burn cap mode (`teamConfig.rules.caps.burn`) | «Zużycie backlogu» (canonical; quote it exactly) |
| Job vs task | job (loanword, lower-case) vs zadanie |
| Enrol / revoke a runner | połącz / unieważnij |
| «you» labels (author of own messages, the graph's owner node) | «Ja» / «Właściciel» (never «Ty») |
| Imperatives in UI text | the standard action verb for buttons and short steps («Zapisz», «Stuknij»); sentences stay impersonal |
| Quoted UI labels | a label quoted inside another string must equal the label in its own key („Do odpowiedzi”, „Uruchom teraz”, „Wznów na ten miesiąc”, „Wszystkie projekty konta”, „Polecenia”, …) |
| Customer's computer | komputer |
| Board lane names (narrow cells on the phone) | «Przyjęte» (approved), «Blokady» (blocked): «Zatwierdzone»/«Zablokowane» are clipped at 390 px; the verb «Zatwierdź» stays for the approve action |

## Brazilian Portuguese (pt-BR)

Register: «você» (neutral, the usual B2B software register); never «tu», never «o senhor/a senhora». Buttons and menu items are infinitives («Salvar», «Adicionar», «Instalar»); sentences address «você» or are impersonal («Não foi possível iniciar a equipe», «Adicione…»). Brazilian spelling (post-1990 orthography: «ação», «equipe», «projeto», no «facto»/«equipa»/«ecrã»); Brazilian vocabulary («arquivo», «tela», «aplicativo», «registro», «compartilhar»). Sentence case; typographic quotes “…” for quoted UI labels; lower-case month and weekday names; dates/numbers come from `Intl` (never hard-code). Portuguese runs ~15–20 % longer than English: prefer the short synonym, no stacked prepositions in buttons/tabs/chips. Board lane names and stat labels are in NARROW cells (about 80 px at 390 px): keep them ≤ 10 characters («Aprovado», «Bloqueios», «Em curso», «QA», «Concluído»).

| ru | en | pt-BR |
|---|---|---|
| Ждут вас | Needs you | Pendências (short: the phone top bar is narrow) |
| Прогон | Run | Execução (pl. execuções) |
| Прогон команды | Team run | Execução da equipe |
| Раннер | Runner | Runner |
| Проект | Project | Projeto |
| Спринт | Sprint | Sprint |
| Доска | Board | Quadro |
| Артефакты | Artifacts | Artefatos |
| Уведомления (the list) | Notices | Avisos |
| Пуши | Push notifications | Notificações push |
| Настройки | Settings | Ajustes (Apple's iOS/macOS word; «Configurações» is not used) |
| Команда | Team | Equipe |
| Задача | Task | Tarefa |
| Задание (job) | Job | job (loanword) |
| Гейт | Gate | Gate |
| Вердикт | Verdict | Veredito |
| Бюджет | Budget | Orçamento |
| Пауза | Paused | Em pausa |
| Утвердить / одобрить | Approve | Aprovar / aprovado; reject = Rejeitar |
| Владелец | Owner | Proprietário |
| Окружение | Environment | Ambiente |
| Журнал прогонов | Run log | Registro de execuções |
| Сессия | Session | Sessão |
| Бэклог | Backlog | Backlog |
| Демо | Demo | Demo |
| Ревью | Review | Revisão |
| Пул-реквест | Pull request | PR |
| Установить | Install | Instalar |
| Отключить | Disconnect | Desconectar |
| Гейт в режиме shadow | Gate, shadow mode | Gate, modo sombra |
| Отложить (snooze) | Snooze | Silenciar |
| Запустить сейчас | Run now | Executar agora |
| Заморозка | Freeze | Freeze (loanword) |
| Chore (kind) | Chore | Manutenção |
| Сложность (tier) | Tier / complexity | Complexidade (leve / médio / pesado); model effort = Esforço |
| Слит (PR state) | Merged | Mesclado |
| Рутина (Claude Code) | Routine | Rotina |
| Оператор | Operator | Operador |
| Компьютер клиента | Customer's computer | computador |
| Revision (config) | Revision | Versão |
| Preset / override | Preset / override | Predefinição / exceção |
| Burn cap mode (`teamConfig.rules.caps.burn`) | Burn | «Consumir backlog» (canonical; quote it exactly) |
| Graph nodes (`teamGraph.node.*`) | | Fila, Segurança, Revisão, Merge, QA, PM (short; use «Queue»/«Security» if a node wraps to 3 lines, as in de) |
| До цели | Goal | Meta |
| Эпик | Epic | Épico |
| Что мешает | What is in the way | O que bloqueia |
| Расхождения | Mismatches | Divergências |

Loanwords (runner, job, sprint, backlog, demo, gate, freeze, merge) are lower-case and used mid-sentence like common nouns; capital only at the start of a sentence/label and in proper names («Sprint 01»). A label quoted inside another string must equal the label in its own key.

Plurals: Portuguese (CLDR pt) has `one` for 0 and 1 (and 0–2 exclusive fractions) and `other` for the rest (`many` is for millions: «1 milhão de projetos»). The catalogue keeps four keys: singular in `one` (it is also shown for 0: «0 tarefa» is correct Brazilian Portuguese), the same plural text in `few`, `many` and `other`. Language names are shown by their own name in every catalogue («Português (Brasil)» — short form «Português»).

### Brazilian Portuguese: decided after the first pass (one term per concept across all chunks)

| Concept | Decision |
|---|---|
| GitHub issue | «issue» (loanword, lower-case), never «tarefa»; «tarefa» is the team's task/job-level work item |
| Pull request | «PR» |
| Bug kind | «Bug» (not «Erro»); feature kind «Funcionalidade»; chore «Manutenção» |
| Settings “App” section | «Aplicativo» |
| Gate outcome | «Passou» / «Não passou» (verdict «Aprovado»); unjudged «Não avaliado» |
| Enrol a runner / revoke | «conectar» / «revogar» (a runner that merely connects to the console says «acessou o console») |
| Release | «lançamento» (lower-case mid-sentence) |
| Resume this month | «Retomar neste mês» (budget action; quoted in commands, team config) |
| Demo reschedule | «Reagendar» (tasks and issues keep «Mover») |
| Steps | «etapa» (not «passo») |
| Rótulos | GitHub labels («Rótulos», not «Etiquetas») |
| Tap | avoid «Toque em» for actions that also exist on desktop: «Escolha», «Use», «selecione» |
| Graph idle node | «livre» / «livres»; in progress «em curso» |
| Run log / audit log | «Registro de execuções» / «registro», never «log» |
| Secrets | «segredo(s)» in env copy |
