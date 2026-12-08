# Review 05-runners (es)

Keys: 354
Fixes: 13

## Fixes
- runners.release: Versión actual del Runner: {{version}} · versión mínima: {{minimum}} → Lanzamiento actual del Runner: {{version}} · versión mínima: {{minimum}} (release = lanzamiento (decided table))
- runners.wizard.steps.params: Ajustes → Parámetros (ru «Параметры»; «Ajustes» is not the glossary term for Settings and would blur it)
- runners.policy.note: El cambio se aplica desde el siguiente Job que tome un Runner. No hace falta volver a conectar ningún Runner. Si el proyecto ejecuta sus Jobs en GitHub Actions, la asignación solo afecta a los Jobs marcados «solo en su equipo». → El cambio se aplica desde el siguiente Job que tome un Runner. No hace falta volver a conectar ningún Runner. Si el proyecto ejecuta sus Jobs en GitHub Actions, la asignación solo afecta a los Jobs marcados «solo en su máquina». (fixed wording of the quoted label; «equipo» is reserved for Team)
- runners.dispatch.actionsHint: La consola inicia el workflow team-console-runner.yml en el repositorio para cada Job. Los Jobs marcados «solo en su equipo» siguen esperando a su Runner: el que elija la asignación del proyecto. → La consola inicia el workflow team-console-runner.yml en el repositorio para cada Job. Los Jobs marcados «solo en su máquina» siguen esperando a su Runner: el que elija la asignación del proyecto. (same quoted label)
- runners.wizard.command.phone: El comando se ejecuta en Terminal en un Mac. Es más fácil empezar allí: abra Ajustes › Runners en ese equipo. O copie el comando y envíeselo a usted mismo. También puede confirmar la solicitud desde aquí. → El comando se ejecuta en Terminal en un Mac. Es más fácil empezar allí: abra Configuración › Runners en ese Mac. O copie el comando y envíeselo a usted mismo. También puede confirmar la solicitud desde aquí. («Configuración» is the glossary term for Settings; «ese equipo» → «ese Mac» (equipo = Team))
- runners.err.openTeam: Abrir ajustes del equipo → Abrir configuración del equipo (Settings = Configuración)
- runners.wizard.command.whatBody: Descarga la versión {{version}} de GitHub en una carpeta temporal, comprueba su suma de verificación con la que muestra la consola y solo entonces la descomprime e inicia la instalación. La instalación crea usuarios de macOS independientes para el Runner, le pide iniciar sesión en Claude en el navegador e inicia el servicio. → Descarga el lanzamiento {{version}} de GitHub en una carpeta temporal, comprueba su suma de verificación con la que muestra la consola y solo entonces la descomprime e inicia la instalación. La instalación crea usuarios de macOS independientes para el Runner, le pide iniciar sesión en Claude en el navegador e inicia el servicio. (release = lanzamiento)
- runners.wizard.command.runbookStep1: Descargue y verifique la versión {{version}}. → Descargue y verifique el lanzamiento {{version}}. (release = lanzamiento)
- runners.wizard.command.leadRunbook: Esta versión del Runner aún no se puede instalar con un solo comando. Instálela primero con la guía y después ejecute el comando de abajo. → Este lanzamiento del Runner aún no se puede instalar con un solo comando. Instálelo primero con la guía y después ejecute el comando de abajo. (release = lanzamiento)
- runners.wizard.command.linux.whatBody: La imagen {{image}} se descarga solo por digest. La consola comprobó su atestación: el proceso de publicación la construyó a partir de la versión {{version}}. Los Jobs se ejecutan en contenedores propios de la misma imagen, sin acceso a la clave del Runner. → La imagen {{image}} se descarga solo por digest. La consola comprobó su atestación: el proceso de lanzamiento la construyó a partir del lanzamiento {{version}}. Los Jobs se ejecutan en contenedores propios de la misma imagen, sin acceso a la clave del Runner. (release = lanzamiento (ru: релизный процесс / выпуск))
- runners.policy.failoverHint: El preferido mientras esté en línea; si guarda silencio más allá del umbral, los de reserva por orden. → El preferido mientras esté en línea; si guarda silencio más allá del umbral, los de reserva en orden. («por orden» means «by command»; «en orden»)
- runners.policy.fallback: Runners de reserva, por orden → Reservas, en orden («por orden» → «en orden»; shortened)
- runners.policy.account: Predeterminada de la cuenta → Regla de la cuenta (shorter (was «Predeterminada de la cuenta», 180% of en))

## Open questions
1. Runner/Job are capitalised mid-sentence per the glossary loanword rows; kept for consistency (alternative: lower-case in running text).
2. «Listo» in selfCheck follows ru «Готово»; if setup really prints «Done» in English, quote «Done».
3. presence.neverSeen «Aún sin conexión» is close to «Sin conexión»; consider «Nunca conectado».
4. «Retorno» (Latin American) vs «Intro» (Spain) for the Return key.
