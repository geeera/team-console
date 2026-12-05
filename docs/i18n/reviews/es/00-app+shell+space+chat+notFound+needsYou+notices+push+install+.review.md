# Review es: 00-app+shell+space+chat+notFound+needsYou+notices+push+install+

Keys: 464
Fixes: 35

## Fixes
- notFound.back: A los proyectos → Volver a proyectos
- push.arrive.back: A «Esperan su respuesta» → Ir a «Esperan su respuesta»
- questions.emptyTitle: En este proyecto no se necesita nada de usted → Nada en este proyecto espera su respuesta
- questions.section.local: Necesita su equipo → Necesita su máquina
- questions.recommend.no-go: No lanzar, aplazar. → Aplazar el lanzamiento.
- board.demoToday: Hoy hay Demo, {{date}} → Demo hoy, {{date}}
- board.moveDemo: Mover la Demo → Mover la demo
- board.lanes: Tareas del Sprint por estado → Tareas del sprint por estado
- board.noSprintTitle: No hay Sprint activo → No hay ningún sprint activo
- board.noSprintHint: El PM creará un Sprint en la próxima planificación. Los PR y las ejecuciones están más abajo. → El PM creará un sprint en la próxima planificación. Los PR y las ejecuciones están más abajo.
- board.tierLabel: Esfuerzo: → Complejidad:
- board.tier.light: bajo → ligero
- board.team.hint.noRunLog: El equipo aún no se ha ejecutado nunca. → El equipo aún no ha realizado ninguna ejecución.
- board.pullsEmpty: No hay Pull Requests abiertos → No hay PR abiertos
- board.runs.log: Registro de ejecuciones completo → Registro completo
- board.runs.unavailable: Registro de ejecuciones no disponible → Registro no disponible
- board.runs.githubLog: Registro de ejecuciones de GitHub → Registro de GitHub
- board.sections.label: Próximos Sprints y Backlog → Próximos sprints y Backlog
- board.sections.next: Próximo Sprint → Próximo sprint
- board.sections.backlogTitle: Tareas sin Sprint → Tareas sin sprint
- board.sections.emptyBacklogHint: Todas las tareas abiertas ya están en Sprints. → Todas las tareas abiertas ya están en sprints.
- board.sections.noNext: Aún no hay próximo Sprint. → Aún no hay próximo sprint.
- board.sections.emptyProjectHint: Añada la primera: aparecerá en el Backlog o en el Sprint que elija. → Añada la primera: aparecerá en el Backlog o en el sprint que elija.
- board.sections.listError: No se pudieron cargar los próximos Sprints y el Backlog → No se pudieron cargar los próximos sprints y el Backlog
- sprintNew.create: Crear Sprint → Crear sprint
- sprintNew.title: Nuevo Sprint → Nuevo sprint
- sprintNew.date: Fecha de la Demo → Fecha de la demo
- sprintNew.after: Un Sprint nuevo siempre va después del último. → Un sprint nuevo siempre va después del último.
- sprintNew.hint: Empezará tras la Demo de {{prev}} ({{date}}). Freeze antes de la Demo: {{freeze}}. → Empezará tras la demo de {{prev}} ({{date}}). Freeze antes de la demo: {{freeze}}.
- sprintNew.hintFirst: Freeze antes de la Demo: {{freeze}}. → Freeze antes de la demo: {{freeze}}.
- sprintNew.errEmpty: Elija la fecha de la Demo. → Elija la fecha de la demo.
- sprintNew.errNameEmpty: Escriba un nombre para el Sprint. → Escriba un nombre para el sprint.
- sprintNew.errName: Ya existe un Sprint con este nombre. → Ya existe un sprint con este nombre.
- sprintNew.errBefore: La Demo de {{sprint}} debe ser posterior a la de {{prev}} ({{date}}). → La demo de {{sprint}} debe ser posterior a la de {{prev}} ({{date}}).
- sprintNew.done: {{sprint}} creado · Demo {{date}} → {{sprint}} creado · demo {{date}}

## Open questions
1. shell.needsYou / shell.badge «Esperan su respuesta» (glossary-mandated) is ~220% of en «Needs you»; may truncate in the narrow tab bar / top bar. Consider a short tab label.
2. Sprint/Demo lower-cased in running text here; the commands chunk still writes «Sprint actual», «Iniciar el siguiente Sprint», «Mover la demo». Align the Sprint casing across chunks.
3. board.stat.runs «Ejecuciones» abbreviates glossary «Registro de ejecuciones» for tile width; board.runNow «Ejecutar» vs glossary «Ejecutar ahora».
4. Apple UI strings (Configuración vs «Ajustes» in es-ES iOS) kept as «Configuración» per glossary.
