# Review: 08-actions+permissionNotAccepted+gate+schedule+teamGraph (pl)

Keys: 414. Fixes: 26.

## Fixes
- `actions.sum.driftLink`: Przenieś joby z powrotem na własne Runnery → Przenieś joby z powrotem na własne runnery (runner lower-case mid-sentence)
- `actions.wf.outdated`: Dostępna jest nowa wersja Runnera: {{old}} → {{new}}. Joby nadal działają na starej. → Dostępna jest nowa wersja runnera: {{old}} → {{new}}. Joby nadal działają na starej. (runner lower-case)
- `actions.switch.change`: Zmień w „Runnerach” → Zmień w sekcji „Runnery” (quoted label must equal Runners title (05), no declension of quote)
- `actions.backRunners`: Wróć do „Runnerów” → Wróć do sekcji „Runnery” (same)
- `gate.ci.pass`: CI zaliczone → CI przeszło (natural pair with «CI nie przeszło»; «Zaliczono» reserved for gate outcome)
- `gate.switch.readiness.title`: Gotowość Runnerów → Gotowość runnerów (lower-case loanword)
- `gate.switch.readiness.none`: Żaden Runner nie obsługuje tego projektu. → Żaden runner nie obsługuje tego projektu. (lower-case)
- `gate.switch.blocked.no-runner`: Nie można przełączyć: żaden Runner nie obsługuje tego projektu. → Nie można przełączyć: żaden runner nie obsługuje tego projektu. (lower-case)
- `gate.switch.blocked.role-keys`: Nie można przełączyć: nie każdy Runner ma klucze QA, REVIEW i SECURITY. → Nie można przełączyć: nie każdy runner ma klucze QA, REVIEW i SECURITY. (lower-case)
- `gate.switch.readinessWarning`: Nie każdy Runner ma klucze przeglądu: ich werdykty nie będą akceptowane. → Nie każdy runner ma klucze przeglądu: ich werdykty nie będą akceptowane. (lower-case)
- `schedule.lead`: Zespół sam rozpoczyna przebieg w wybrane dni i o wybranych godzinach. Jeśli przebieg już trwa, zespół jest wstrzymany lub żaden Runner nie jest gotowy, taki start jest pomijany. → Zespół sam rozpoczyna przebieg w wybrane dni i o wybranych godzinach. Jeśli przebieg już trwa, zespół jest wstrzymany lub żaden runner nie jest gotowy, taki start jest pomijany. (lower-case)
- `schedule.outcome.no-runner`: żaden Runner nie był gotowy → żaden runner nie był gotowy (lower-case)
- `schedule.outcome.access-source-hosted`: subskrypcji nie można używać na tym Runnerze → subskrypcji nie można używać na tym runnerze (lower-case)
- `schedule.consent.missing`: Zaznacz, że ryzyko jest zrozumiałe, aby włączyć harmonogram. → Aby włączyć harmonogram, należy potwierdzić zrozumienie ryzyka. (stiff calque)
- `teamGraph.state.idle`: wolny → bez zadań (gendered «wolny»)
- `teamGraph.state.idlePlural`: wolni → bez zadań (gendered «wolni»)
- `teamGraph.tier.dev`: standardowi → standard (neutral, narrow; no gendered plural)
- `teamGraph.tier.dev-light`: lekcy → lekki (neutral, matches glossary tier words)
- `teamGraph.tier.dev-heavy`: ciężcy → ciężki (neutral, matches glossary tier words)
- `teamGraph.queue.caps`: do {{n}} na Sprint · {{p}} naraz → do {{n}} na sprint · {{p}} naraz (sprint lower-case, declined)
- `teamGraph.merge.open`: PR oczekują: {{n}} → PR czekają: {{n}} («oczekują» stiff, shorter)
- `teamGraph.runners.none`: brak Runnera → brak runnera (lower-case)
- `teamGraph.details.waitsRunner`: czeka na Runner → czeka na runnera (lower-case, declined)
- `teamGraph.details.more`: I jeszcze zadania: {{n}}. → Jeszcze zadań: {{n}}. (unidiomatic «I jeszcze zadania: n»)
- `teamGraph.details.devTasks`: Zadań na Sprint → Zadań na sprint (lower-case)
- `teamGraph.details.configureSprint`: Skonfiguruj Sprint → Skonfiguruj sprint (lower-case)

## Open questions
- Weekday abbreviations `ndz` vs Intl's `niedz.`; kept `pon/wt/śr/czw/pt/sob/ndz`.
- teamGraph idle chip «bez zadań» (9 chars vs 4 in en) may wrap in the narrow node; fallback «wolne».
- `actions.switch.change`/`backRunners` now «w sekcji „Runnery”» (~140 % of en); shorten to «Zmień: „Runnery”» if the button wraps.
- Left unchanged: `Runner {{old}}` at sentence start, «gate'y» with a straight apostrophe (en uses a curly one).
