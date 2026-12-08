# Review 06-jobs+orchestration+run+quickTask+budget

Keys: 298. Fixes: 63 (mostly casing of runner/job/sprint/backlog/demo/freeze mid-sentence).

## Fixes
- jobs.card.waitingForRunner: Oczekiwanie na wolny Runner → Oczekiwanie na wolny runner
- jobs.card.events: Zdarzenia Joba → Zdarzenia joba
- jobs.view.recent: Ostatnie Joby → Ostatnie joby
- jobs.view.loading: Wczytywanie Jobów… → Wczytywanie jobów…
- jobs.view.emptyHint: Uruchom Job przyciskiem „Uruchom” — Runner pobierze go przy następnym odpytaniu. → Uruchom job przyciskiem „Uruchom” — runner odbierze go przy następnym sprawdzaniu kolejki.
- jobs.view.recentEmpty: Brak zakończonych Jobów → Brak zakończonych jobów
- jobs.view.errorTitle: Nie udało się wczytać Jobów → Nie udało się wczytać jobów
- jobs.view.emptyHintMember: Pojawią się tu Joby uruchomione przez właściciela konta. → Pojawią się tu joby uruchomione przez właściciela konta.
- jobs.runNow.hint: Przegląd i czat z PM uruchamia się z własnych miejsc: z PR i z sekcji „Czat”. → Przegląd i czat z PM uruchamiają się z własnych miejsc: z PR i z sekcji „Czat”.
- jobs.runNow.queuedWaiting: {{kind}}: w kolejce. Ruszy, gdy Runner wróci. → {{kind}}: w kolejce. Ruszy, gdy runner wróci.
- jobs.err.exists: Job tego rodzaju już jest w kolejce lub się wykonuje. Należy poczekać na jego zakończenie. → Job tego rodzaju już czeka w kolejce lub jest wykonywany. Należy poczekać na jego zakończenie.
- jobs.err.timeout: Konsola nie odpowiedziała na czas. Odśwież listę: Job mógł trafić do kolejki. → Konsola nie odpowiedziała na czas. Odśwież listę: job mógł trafić do kolejki.
- jobs.availability.offlineOwner: Job trafi do kolejki i ruszy, gdy Runner połączy się ponownie. → Job trafi do kolejki i ruszy, gdy runner połączy się ponownie.
- jobs.availability.offlineMember: Joby ruszą, gdy Runner połączy się ponownie. → Joby ruszą, gdy runner połączy się ponownie.
- jobs.availability.pausedOwner: Do tego czasu Job poczeka w kolejce. → Do tego czasu job poczeka w kolejce.
- jobs.none.title: Brak Runnera dla tego projektu → Brak runnera dla tego projektu
- jobs.none.owner: Żaden Runner konta nie obsługuje projektu {{project}}, więc Job nie może jeszcze ruszyć. Należy dodać projekt do listy Runnera lub podłączyć nowy Runner. → Żaden runner konta nie obsługuje projektu {{project}}, więc job nie może jeszcze ruszyć. Należy dodać projekt do listy runnera lub podłączyć nowy runner.
- jobs.none.member: Żaden Runner konta nie obsługuje jeszcze tego projektu. Runner może podłączyć właściciel konta. → Żaden runner konta nie obsługuje jeszcze tego projektu. Runner może podłączyć właściciel konta.
- jobs.none.d3Title: Ten Runner nie obsługuje tych projektów → Ten runner nie obsługuje tych projektów
- jobs.none.d3: Runner „{{runner}}” działa na subskrypcji Claude innego właściciela konta. W trybie „Wszystkie projekty konta” taki Runner obsługuje tylko projekty swojego właściciela, a ten projekt został utworzony przez innego użytkownika. Należy podłączyć własny Runner lub poprosić właściciela Runnera o ręczne dodanie projektu {{project}} do jego listy. → Runner „{{runner}}” działa na subskrypcji Claude innego właściciela konta. W trybie „Wszystkie projekty konta” taki runner obsługuje tylko projekty swojego właściciela, a ten projekt utworzył aktualnie zalogowany użytkownik. Należy podłączyć własny runner lub poprosić właściciela runnera o ręczne dodanie projektu {{project}} do jego listy.
- jobs.none.d3Connect: Podłącz Runner → Podłącz runner
- jobs.none.d3MineTitle: Własny Runner nie obsługuje tego projektu → Własny runner nie obsługuje tego projektu
- jobs.none.d3Mine: Własny Runner „{{runner}}” działa na własnej subskrypcji Claude. W trybie „Wszystkie projekty konta” obsługuje tylko własne projekty, a projekt {{project}} utworzył inny właściciel konta. Aby Runner obsługiwał też ten projekt, należy ręcznie dodać go do listy Runnera. → Własny runner „{{runner}}” działa na własnej subskrypcji Claude. W trybie „Wszystkie projekty konta” obsługuje tylko własne projekty, a projekt {{project}} utworzył inny właściciel konta. Aby runner obsługiwał też ten projekt, należy ręcznie dodać go do listy runnera.
- jobs.none.d3MineOpen: Otwórz Runner „{{runner}}” → Otwórz runner „{{runner}}”
- jobs.none.whyBody: Subskrypcja Claude jest osobista: za pracę, którą wykonuje, odpowiada jej właściciel. Dlatego Runner z subskrypcją przejmuje projekty innego właściciela tylko wtedy, gdy ten je sam doda. → Subskrypcja Claude jest osobista: za pracę, którą wykonuje, odpowiada jej właściciel. Dlatego runner z subskrypcją przejmuje projekty innego właściciela tylko wtedy, gdy ten je sam doda.
- jobs.none.memberNamed: Żaden Runner konta nie obsługuje jeszcze tego projektu. Runner może podłączyć właściciel konta — {{owners}}. → Żaden runner konta nie obsługuje jeszcze tego projektu. Runner może podłączyć właściciel konta — {{owners}}.
- jobs.none.d3Named: Runner „{{runner}}” działa na subskrypcji Claude, której właścicielem jest {{owner}}. W trybie „Wszystkie projekty konta” taki Runner obsługuje tylko projekty swojego właściciela, a ten projekt został utworzony przez innego użytkownika. Należy podłączyć własny Runner lub poprosić właściciela Runnera o ręczne dodanie projektu {{project}} do jego listy. → Runner „{{runner}}” działa na subskrypcji Claude, której właścicielem jest {{owner}}. W trybie „Wszystkie projekty konta” taki runner obsługuje tylko projekty swojego właściciela, a ten projekt utworzył aktualnie zalogowany użytkownik. Należy podłączyć własny runner lub poprosić właściciela runnera o ręczne dodanie projektu {{project}} do jego listy.
- jobs.none.d3MineNamed: Własny Runner „{{runner}}” działa na własnej subskrypcji Claude. W trybie „Wszystkie projekty konta” obsługuje tylko własne projekty, a projekt {{project}} utworzył inny właściciel — {{owner}}. Aby Runner obsługiwał też ten projekt, należy ręcznie dodać go do listy Runnera. → Własny runner „{{runner}}” działa na własnej subskrypcji Claude. W trybie „Wszystkie projekty konta” obsługuje tylko własne projekty, a projekt {{project}} utworzył inny właściciel — {{owner}}. Aby runner obsługiwał też ten projekt, należy ręcznie dodać go do listy runnera.
- orchestration.state.stopping: Zespół zatrzyma się po bieżącym Jobie → Zespół zatrzyma się po bieżącym jobie
- orchestration.wait.nextMissing: Krok {{step}} zakończył się bez planu — zaktualizuj Runner lub kontynuuj → Krok {{step}} zakończył się bez planu — zaktualizuj runner lub kontynuuj
- orchestration.wait.stepLost: Krok {{step}} został dwukrotnie utracony — sprawdź Runner i kontynuuj → Krok {{step}} został dwukrotnie utracony — sprawdź runner i kontynuuj
- orchestration.reason.noRunner: Nie można jeszcze uruchomić zespołu: żaden Runner nie obsługuje tego projektu. → Nie można jeszcze uruchomić zespołu: żaden runner nie obsługuje tego projektu.
- orchestration.outcome.startedWaiting: Zespół uruchomiony: pierwszy krok ruszy, gdy Runner wróci. → Zespół uruchomiony: pierwszy krok ruszy, gdy runner wróci.
- orchestration.outcome.stopped: Zespół zatrzymany, jego Joby anulowano. → Zespół zatrzymany, jego joby anulowano.
- orchestration.confirm.message: Bieżący krok i wszystkie Joby tego przebiegu zostaną anulowane — zwykle w ciągu minuty. → Bieżący krok i wszystkie joby tego przebiegu zostaną anulowane — zwykle w ciągu minuty.
- orchestration.confirm.graceful: Dokończ bieżący Job → Dokończ bieżący job
- orchestration.confirm.gracefulNote: Dokończ bieżący Job — nic nowego się nie zacznie, a bieżący Job zostanie doprowadzony do końca. → Dokończ bieżący job — nic nowego się nie zacznie, a bieżący job zostanie doprowadzony do końca.
- orchestration.err.exists: Wykonuje się inny Job orkiestratora, na przykład slot uruchomiony przyciskiem „Uruchom”. Należy poczekać na jego zakończenie. → Wykonuje się inny job orkiestratora, na przykład slot uruchomiony przyciskiem „Uruchom”. Należy poczekać na jego zakończenie.
- run.state.startingOffline: Pierwszy krok ruszy, gdy Runner wróci. → Pierwszy krok ruszy, gdy runner wróci.
- run.waiting.stepLost: Krok zespołu został dwukrotnie przerwany. Należy sprawdzić Runner, a potem zatrzymać przebieg i uruchomić go od nowa. → Krok zespołu został dwukrotnie przerwany. Należy sprawdzić runner, a potem zatrzymać przebieg i uruchomić go od nowa.
- run.leaseLapsed: Runner od dawna nie odpowiada w sprawie tego Joba. Jeśli tak pozostanie, konsola oznaczy go jako utracony i ponowi. → Runner od dawna nie odpowiada w sprawie tego joba. Jeśli tak pozostanie, konsola oznaczy go jako utracony i ponowi.
- quickTask.sprint.legend: Do którego Sprintu → Do którego sprintu
- quickTask.sprint.backlog: Do Backlogu → Do backlogu
- quickTask.sprint.hint: {{sprint}}, Demo {{date}}. → {{sprint}}, demo {{date}}.
- quickTask.sprint.noDate: {{sprint}}, data Demo nie została wyznaczona. → {{sprint}}, data demo nie została wyznaczona.
- quickTask.sprint.frozen: Freeze do Demo {{date}}: {{sprint}} nie przyjmuje już nowych zadań. → Freeze do demo {{date}}: {{sprint}} nie przyjmuje już nowych zadań.
- quickTask.sprint.frozenNoDate: {{sprint}} ma Freeze: nie przyjmuje już nowych zadań. → {{sprint}} ma freeze: nie przyjmuje już nowych zadań.
- quickTask.sprint.noCurrent: Brak bieżącego Sprintu. → Brak bieżącego sprintu.
- quickTask.sprint.noNext: Nie ma jeszcze następnego Sprintu. → Nie ma jeszcze następnego sprintu.
- quickTask.sprint.backlogHint: Bez Sprintu: zadanie pozostanie propozycją, a o jego podjęciu zdecyduje się na Demo. → Bez sprintu: zadanie pozostanie propozycją, a o jego podjęciu zdecyduje się podczas demo.
- quickTask.sprint.loading: Wczytywanie Sprintów… → Wczytywanie sprintów…
- quickTask.sprint.error: Nie udało się wczytać Sprintów: na razie zadanie można wysłać tylko do Backlogu. → Nie udało się wczytać sprintów: na razie zadanie można wysłać tylko do backlogu.
- quickTask.done.meta: {{name}} · {{time}} · w imieniu użytkownika → {{name}} · {{time}} · w imieniu zalogowanego użytkownika
- quickTask.done.backlog: W Backlogu: o podjęciu zadania zdecyduje się na Demo. → W backlogu: o podjęciu zadania zdecyduje się podczas demo.
- quickTask.err.frozen.title: {{sprint}} nie przyjmuje nowych zadań do Demo → {{sprint}} nie przyjmuje nowych zadań do demo
- quickTask.err.frozen.message: Zadanie nie zostało utworzone, tekst jest zachowany. Po wybraniu innego Sprintu zostanie od razu wysłane. → Zadanie nie zostało utworzone, tekst jest zachowany. Po wybraniu innego sprintu zostanie od razu wysłane.
- quickTask.err.frozen.toBacklog: Do Backlogu → Do backlogu
- quickTask.err.sprintGone.title: Ten Sprint został zamknięty lub zniknął → Ten sprint został zamknięty lub zniknął
- quickTask.err.sprintGone.message: Zadanie nie zostało utworzone, tekst jest zachowany. Lista Sprintów została odświeżona — należy wybrać ponownie. → Zadanie nie zostało utworzone, tekst jest zachowany. Lista sprintów została odświeżona — należy wybrać ponownie.
- budget.stop.body: Zespół zatrzymał się: wydano {{spent}} z {{budget}} za {{month}} (szacunek Claude Code). Trwające Joby dokończono, nowe nie ruszą. → Zespół zatrzymał się: wydano {{spent}} z {{budget}} za {{month}} (szacunek Claude Code). Trwające joby dokończono, nowe nie ruszą.
- budget.overshoot: Przekroczenie jest ograniczone do Jobów, które już trwają: każdy może działać do swojego limitu minut. Kwota tutaj to dolna granica; twardym limitem jest limit przestrzeni roboczej Anthropic. → Przekroczenie jest ograniczone do jobów, które już trwają: każdy może działać do swojego limitu minut. Kwota tutaj to dolna granica; twardym limitem jest limit przestrzeni roboczej Anthropic.
- jobs.none.open: reverted to „Otwórz Ustawienia › Runnery” (matches the Runnery label in 05-runners)
- quickTask.sprint.freezeChip: Freeze → freeze (chip, en is lower-case)
- jobs.none.d3 / d3Named: «został utworzony przez innego użytkownika» → «utworzył aktualnie zalogowany użytkownik» (meaning: ru/en say the viewer created the project)
- jobs.runNow.hint: «uruchamia się» → «uruchamiają się» (two subjects); jobs.err.exists, emptyHint: calque «odpytanie» removed.

## Open questions
1. Imperative vs impersonal sentences: «Odśwież stronę i spróbuj ponownie» next to «Należy poczekać» — mix kept per decided table (plain action verbs fine); confirm.
2. jobs.state.claimed «Przejęty» and failed «Błąd» kept as-is.
3. quickTask.done.meta «w imieniu zalogowanego użytkownika» (ru: «от вашего имени») — acceptable?
4. jobs.none.d3Title «Ten runner nie obsługuje tych projektów» is vague vs ru «ваши проекты».
