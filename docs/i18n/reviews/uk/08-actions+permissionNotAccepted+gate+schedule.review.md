# Review: 08-actions+permissionNotAccepted+gate+schedule

Keys: 308
Fixes: 13

- actions.wf.outdated: Вийшла нова версія раннера: {{old}} → {{new}}. Завдання йдуть і на старій. → Вийшла нова версія раннера: {{old}} → {{new}}. Завдання виконуються й на старій. (Russianism «йдуть»)
- actions.pr.err.unverified: Консоль не змогла підтвердити репозиторій проєкту на GitHub. Перевірте, що застосунок установлено на цей репозиторій. → Консоль не змогла підтвердити репозиторій проєкту на GitHub. Перевірте, що застосунок встановлено на цей репозиторій. (standard «встановлено»)
- actions.err.unverified: Консоль не змогла підтвердити репозиторій проєкту на GitHub. Перевірте, що застосунок установлено на цей репозиторій. → Консоль не змогла підтвердити репозиторій проєкту на GitHub. Перевірте, що застосунок встановлено на цей репозиторій. (standard «встановлено»)
- actions.access.missing: Команда працює на підписці Claude, а підписка не виконується на GitHub Actions. → Команда працює на підписці Claude, а підписку на GitHub Actions використати не можна. (meaning: subscription cannot be used there)
- actions.env.secret.unknown: Не перевірити, доки застосунок не отримав права (крок 2) → Перевірити не вдасться, доки застосунок не отримає права (крок 2) (natural wording)
- gate.ci.fail: CI впав → CI не пройдено (colloquial «впав»; symmetric with «CI пройдено»)
- gate.verdicts.earlier: Ранні вердикти: {{n}} → Попередні вердикти: {{n}} (natural «earlier»)
- gate.source.github: Злиття вирішує гейт GitHub; гейт консолі працює в тіні. → Злиття вирішує гейт GitHub; гейт консолі працює в тіньовому режимі. (established term: тіньовий режим)
- gate.shadow.agree: Тінь: гейти GitHub і консолі збіглися. → Тіньовий режим: гейти GitHub і консолі збіглися. (same)
- gate.shadow.mismatch: Тінь: гейти розійшлися ({{keys}}). → Тіньовий режим: гейти розійшлися ({{keys}}). (same)
- gate.shadow.none: Тінь: гейти ще не порівнювалися. → Тіньовий режим: гейти ще не порівнювалися. (same)
- gate.switch.current.github: Зараз вирішує гейт GitHub, гейт консолі працює в тіні. → Зараз вирішує гейт GitHub, гейт консолі працює в тіньовому режимі. (same)
- gate.switch.confirm.githubBody: Злиття знову вирішуватиме гейт GitHub, а гейт консолі й далі працюватиме в тіні. → Злиття знову вирішуватиме гейт GitHub, а гейт консолі й далі працюватиме в тіньовому режимі. (same)

## Open questions
1. Shadow gate wording: «тіньовий режим» chosen; owner to confirm.
2. gate.outcome.* «Пройдено/Не пройдено» (impersonal) vs gate masculine «Пройдений»: left impersonal.
3. schedule.remove «Прибрати» vs «Вилучити»/«Видалити»: left.
