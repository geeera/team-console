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
