# Review 07-teamConfig (pl)

Keys: 271 (+ teamConfig.rules.language.pl). Fixes: 16.

- teamConfig.preset.hint.max: Fable 5.1 — wszyscy programiści, Opus 5.5 — wszyscy pozostali. → Fable 5.1 — dla wszystkich programistów, Opus 5.5 — dla pozostałych.
- teamConfig.role.off: Wyłączona: nie tworzy się dla niej zadań. → Wyłączona: nie powstają dla niej joby.
- teamConfig.role.limitsAria: {{role}}: limity na zadanie → {{role}}: limity na job
- teamConfig.picker.effortHint: Jak długo model rozumuje przed odpowiedzią. Podąża za modelem, o ile nie zostanie zmieniony. → Jak długo model rozumuje przed odpowiedzią. Zmienia się wraz z modelem, dopóki nie zostanie ustawiony ręcznie.
- teamConfig.limits.minutes: Minut na zadanie → Minut na job
- teamConfig.limits.turns: Kroków na zadanie → Kroków na job
- teamConfig.limits.parallel: Zadań równolegle → Jobów równolegle
- teamConfig.limits.overshoot: Trwające zadania mogą przekroczyć budżet: każde działa do własnego limitu minut. → Trwające joby mogą przekroczyć budżet: każdy działa do własnego limitu minut.
- teamConfig.access.levers: Przy subskrypcji wyłączają się dźwignie kosztów: cache promptów i wybór tego, co czyta recenzent, działają tylko z kluczem API. → Przy subskrypcji wyłączają się opcje ograniczania kosztów: cache promptów i wybór tego, co czyta recenzent, działają tylko z kluczem API.
- teamConfig.rules.cost.subOnly: Działa tylko z kluczem API: przy subskrypcji dźwignie kosztów są wyłączone. → Działa tylko z kluczem API: przy subskrypcji opcje ograniczania kosztów są wyłączone.
- teamConfig.rules.cost.batchReason: Tryb wsadowy pasuje do pojedynczych zapytań, a każde zadanie zespołu to pętla agenta. Nie ma zastosowania. → Tryb wsadowy pasuje do pojedynczych zapytań, a każdy job zespołu to pętla agenta. Nie ma zastosowania.
- teamConfig.field.role.max_minutes: minut na zadanie → minut na job
- teamConfig.field.role.max_turns: kroków na zadanie → kroków na job
- teamConfig.field.role.max_parallel: zadań równolegle → jobów równolegle
- teamConfig.review.applies: Zostanie zastosowane od następnego zadania; trwające zadania działają według starego ustawienia. → Zostanie zastosowane od następnego joba; trwające joby działają według starego ustawienia.
- teamConfig.offline: Brak sieci. Zmiany zostaną tutaj, ale nie można ich wysłać. → Brak sieci. Zmiany zostaną zachowane tutaj, ale nie można ich wysłać.
- teamConfig.history.replaceTitle: Zastąpić zmiany wersją? → Zastąpić niezapisane zmiany wybraną wersją?
- teamConfig.budget.waivedBody: {{date}} wybrano „Wznów w tym miesiącu”. Wydano {{spent}} z {{budget}}; budżet nie zatrzyma zespołu do {{until}}. → {{date}} wybrano „Wznów na ten miesiąc”. Wydano {{spent}} z {{budget}}; budżet nie zatrzyma zespołu do {{until}}.
Reasons: job = job (limits/role.off/batchReason/applies/overshoot), preset.hint.max parallel with the other hints, effortHint calque, "dźwignie kosztów" calque → "opcje ograniczania kosztów", offline/replaceTitle clarity, waivedBody aligned to 03 resume label "Wznów na ten miesiąc".

Open questions:
1. Draft: this chunk uses "wersja robocza" (clashes with "wersja" = revision); 04 uses "szkic". Pick one across chunks.
2. history.useAsDraft "Użyj jako roboczej" is elliptical; consider "Użyj jako szkicu" if (1) resolves to szkic.
3. waivedEnds uses "wyjątek" for waiver (ru «исключение») — same word as override.
