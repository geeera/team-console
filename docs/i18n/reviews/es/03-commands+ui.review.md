# Review 03-commands+ui (es)

Keys: 351 (flattened; verified below). Fixes: 24

- commands.slot.qa: Verificación (QA) → QA
- commands.slot.qaL: la verificación (QA) → QA
- commands.slot.qaN: verificación (QA) → QA
- commands.group.team: Trabajo del equipo → Equipo
- commands.setup.t: La ejecución desde aquí no está configurada: {{slots}} → «Ejecutar ahora» sin configurar: {{slots}}
- commands.error.notConfigured: La ejecución de «{{slot}}» desde aquí no está configurada. Actualice el estado para ver qué configurar. → «Ejecutar ahora» no está configurado para «{{slot}}». Actualice el estado para ver qué configurar.
- commands.setup.b: Planificación, desarrollo y verificación son rutinas distintas, cada una con su propio token de ejecución. La consola necesita dos valores por rutina, que se definen una sola vez desde un equipo; las ejecuciones ya configuradas funcionan desde ahora. → Planificación, desarrollo y QA son rutinas distintas, cada una con su propio token de ejecución. La consola necesita dos valores por rutina, que se definen una sola vez desde su máquina; las ejecuciones ya configuradas funcionan desde ahora.
- commands.setup.s2: Guarde ambos valores como secretos de la consola: en la carpeta team-console, en el terminal donde ya ejecutó npx wrangler login (como con OWNER_EMAIL en la lista del propietario). Cada comando pedirá el valor en un campo oculto y no quedará en el historial del terminal: → Guarde ambos valores como secretos de la consola: en la carpeta team-console, en la terminal donde ya ejecutó npx wrangler login (como con OWNER_EMAIL en la lista del propietario). Cada comando pedirá el valor en un campo oculto y no quedará en el historial de la terminal:
- commands.row.busy: En curso desde {{time}}. Una segunda ejecución, no antes de {{until}} → En curso desde {{time}}. Nuevo inicio no antes de {{until}}
- commands.row.unknown: La solicitud de las {{time}} no tuvo respuesta. Revise el registro; puede repetir no antes de {{until}} → La solicitud de las {{time}} no tuvo respuesta. Revise el registro; puede reintentar a partir de {{until}}
- commands.dialog.resumeBudget: La pausa se quitará, pero mientras el gasto del mes no baje del presupuesto, no se iniciarán tareas nuevas. Para continuar este mes, elija «Reanudar este mes» en «Esperan su respuesta». → La pausa se quitará, pero mientras el gasto del mes alcance el presupuesto, no se iniciará nada nuevo. Para continuar este mes, elija «Reanudar este mes» en «Esperan su respuesta».
- commands.banner.liftsRest: La próxima ejecución programada quitará la pausa: el equipo no la tiene en cuenta. Para detener el trabajo, ponga la pausa desde el chat del equipo (habilidad pause). → La próxima ejecución programada quitará la pausa: el equipo no la tiene en cuenta. Para detener el trabajo, ponga la pausa desde el chat del equipo (skill pause).
- commands.why.pauseUnreliable: Una pausa desde la consola no se mantendrá aquí: el equipo creó el registro de ejecuciones. Ponga la pausa desde el chat del equipo (habilidad pause) → Una pausa desde la consola no se mantendrá aquí: el equipo creó el registro de ejecuciones. Ponga la pausa desde el chat del equipo (skill pause)
- commands.error.pauseUnreliable: La pausa desde la consola aún no es fiable en este proyecto: el equipo creó el registro de ejecuciones y la próxima ejecución podría quitar la pausa. Ponga la pausa desde el chat del equipo (habilidad pause). No se ha cambiado nada. → La pausa desde la consola aún no es fiable en este proyecto: el equipo creó el registro de ejecuciones y la próxima ejecución podría quitar la pausa. Ponga la pausa desde el chat del equipo (skill pause). No se ha cambiado nada.
- commands.batch.why.legal: asunto legal → legal
- commands.batch.why.no-recommendation: el equipo no dio recomendación → sin recomendación
- commands.request.one: Una petición cada vez: otro Sprint o un puesto en la cola. Al elegir una se descarta la otra. El nivel de esfuerzo y la gravedad del error los fija el equipo; si no son correctos, escriba al PM. → Una petición cada vez: otro Sprint o un puesto en la cola. Al elegir una se descarta la otra. El nivel de complejidad y la gravedad del error los fija el equipo; si no son correctos, escriba al PM.
- commands.snooze.hint: Avisos push de {{name}}, en todos sus dispositivos. → Notificaciones push de {{name}}, en todos sus dispositivos.
- commands.snooze.dialog.body: Avisos push de este proyecto, en todos sus dispositivos. → Notificaciones push de este proyecto, en todos sus dispositivos.
- commands.snooze.nopush: Los avisos push están desactivados en este dispositivo → Push desactivado en este dispositivo
- commands.snooze.dialog.when: Durante cuánto tiempo → Duración
- ui.datePicker.placeholder: DD/MM/AAAA → DD.MM.AAAA
- ui.datePicker.invalid: Esa fecha no existe. Escríbala como DD/MM/AAAA, por ejemplo {{example}}. → Esa fecha no existe. Escríbala como DD.MM.AAAA, por ejemplo {{example}}.
- ui.frame.open: Abrir en una pestaña nueva → Abrir en pestaña nueva

## Open questions
1. Registro de ejecuciones (23 chars vs 7 for "Run log") as link text in banner/status/result: glossary term kept; may wrap on 390 px.
2. «Sprint»/«Backlog» capitalised mid-sentence follows the glossary; lower case would read more natural.
3. status.progress «Listo» (ru Готово) vs board column «Hecho»: kept Listo as it is a progress label.
4. skill pause: kept as loanword «skill»; confirm.
