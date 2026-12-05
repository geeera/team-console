# Review: 08-actions+permissionNotAccepted+gate+schedule+teamGraph (es)

Keys: 414. Fixes: 25.

## Fixes
- `actions.lead`: Los Jobs de {{project}} se ejecutarán en su repositorio {{repo}} con GitHub Actions, así que no hace falta que ningún equipo suyo esté encendido. Son hasta tres pasos en GitHub; el resto lo comprueba la consola. → Los Jobs de {{project}} se ejecutarán en su repositorio {{repo}} con GitHub Actions, así que no hace falta que ninguna máquina suya esté encendida. Son hasta tres pasos en GitHub; el resto lo comprueba la consola.
- `actions.row.sub.off`: Jobs en su repositorio, sin ningún equipo suyo encendido → Jobs en su repositorio, sin ninguna máquina suya encendida
- `actions.st.off`: No → Desactivado
- `actions.st.on`: Sí → Activado
- `actions.row.chip.off`: No → Desactivado
- `actions.row.chip.on`: Sí → Activado
- `actions.st.outdated`: Hay novedades → Hay actualización
- `actions.sub.warning`: aviso → nota
- `actions.sub.unknown`: sin revisar → sin comprobar
- `actions.row.chip.unknown`: Sin revisar → Sin comprobar
- `actions.run.state.failed`: Con error → Fallido
- `actions.env.rules.ok`: Sin revisores obligatorios ni temporizador de espera → Sin revisores ni temporizador de espera
- `actions.perm.why.workflows`: Workflows, escritura: GitHub lo exige para cualquier archivo de .github/workflows. La consola lo recibe para un solo clic en «Abrir un PR» y lo revoca justo después. → Workflows, escritura: GitHub lo exige para cualquier archivo de .github/workflows. La consola lo recibe para un solo clic en «Abrir un PR con el archivo» y lo revoca justo después.
- `actions.err.rate`: Se comprobó demasiadas veces. Podrá volver a comprobar a las {{time}}. → Demasiadas comprobaciones seguidas. Podrá volver a comprobar a las {{time}}.
- `actions.err.forbidden.back`: Volver a la configuración del proyecto → Volver a la configuración
- `gate.outcome.passed`: Aprobado → Superado
- `gate.outcome.blocked`: No aprobado → No superado
- `gate.verdicts.current`: versión actual → commit actual
- `gate.verdicts.stale`: versión anterior → commit anterior
- `schedule.outcome.late`: la hora de inicio había pasado hacía más de 30 minutos → ya habían pasado más de 30 minutos desde la hora de inicio
- `schedule.error.time`: Introduzca la hora como HH:MM, de 00:00 a 23:59. → Escriba la hora como HH:MM, de 00:00 a 23:59.
- `teamGraph.hero.label`: Progreso de la ejecución → Progreso
- `teamGraph.runners.paused`: en pausa, las tareas esperan → en pausa, tareas en espera
- `teamGraph.runners.offline`: sin conexión, las tareas esperan → sin conexión, tareas en espera
- `teamGraph.a11y.hint`: Las flechas se mueven entre las etapas en el orden del flujo, Inicio y Fin van a la primera y a la última, y Intro abre los detalles de una etapa. → Use las flechas para moverse entre las etapas en el orden del flujo, Inicio y Fin para ir a la primera y a la última, e Intro para abrir los detalles de una etapa.

## Open questions
- teamGraph.tier.dev-heavy «pesado» vs glossary complexity «alto» (07 uses «tareas pesadas»).
- teamGraph.merge.mergedRun still ~1.6x English; no shorter wording keeps «this run».
- Chips On/Off now «Activado/Desactivado» (Apple) instead of «Sí/No»; confirm width.
