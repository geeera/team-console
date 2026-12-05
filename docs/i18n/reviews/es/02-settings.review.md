# Review 02-settings (es)

Keys: 173
Fixes: 15

## Fixes
- `settings.projects.row.checking`: Comprobando setup… → Comprobando configuración… (glossary: Настройки/setup = configuración, no «setup»)
- `settings.projects.row.unknown`: No se pudo comprobar el setup → No se pudo comprobar la configuración (same)
- `settings.add.duplicateLink`: Abrir su setup → Abrir configuración (same; length)
- `settings.setup.openSetup`: Abrir setup del proyecto → Abrir configuración (same; length)
- `settings.setup.stepsAria`: Pasos del setup → Pasos de configuración (same)
- `settings.setup.loadFailed`: No se pudo comprobar el setup → No se pudo comprobar la configuración (same)
- `settings.app.subMac`: En Safari, elija Archivo → «Añadir al Dock…» → En Safari, elija Archivo → «Añadir al Dock…». (missing final period as in ru)
- `settings.app.subMenu`: Instale desde el menú del navegador: ⋮ → Instalar {{app}}. ¿Ya está instalada? Abra la app desde su icono. → Instale desde el menú del navegador: ⋮ → «Instalar {{app}}». ¿Ya está instalada? Abra la app desde su icono. (quote the menu item as in ru)
- `settings.app.copyFailed`: No se pudo copiar. Copie la dirección de la barra de direcciones. → No se pudo copiar. Cópiela manualmente desde la barra de direcciones. (repetition «dirección… direcciones»)
- `settings.projects.offline`: Sin conexión. Esta lista es de {{time}}. Para añadir o archivar un proyecto hace falta conexión. → Sin conexión. Esta lista es de las {{time}}. Para añadir o archivar un proyecto hace falta conexión. ({{time}} is a clock time; «es de {{time}}» ungrammatical)
- `settings.step.unknown`: No comprobado → Error al comprobar (ru/en mean «could not check», not «not checked» (differs from skipped); short)
- `settings.step.skippedWhy`: Antes hace falta el paso anterior. → Primero hace falta el paso anterior. (stiff «Antes… anterior»)
- `settings.step.how`: Cómo solucionarlo → Cómo corregir (length 170% → 130%)
- `settings.archive.body`: Sale de la lista de proyectos y de «Esperan su respuesta», y no recibirá avisos de él. Sus issues, el chat y los archivos en GitHub se quedan como están. → Sale de la lista de proyectos y de «Esperan su respuesta», y no recibirá notificaciones de él. Sus issues, el chat y los archivos en GitHub se quedan como están. («avisos» is the Notices list; en/ru say notifications)
- `settings.add.unavailable.permission`: «los ajustes de instalación» → «la configuración de instalación» (term consistency with Configuración)

## Open questions
1. Over 130% but kept for meaning: «Comprobar de nuevo» (18 vs 11), «Comprobar y añadir» (18 vs 13), «Comprobando configuración…» row status (26 vs 15). Shorter options: «Reintentar» / «Validar y añadir».
2. `settings.skin.title` «Aspecto» confirmed (ru «Вид», en «Look»).
3. «owner/repo», «issues», «Only select repositories», GitHub paths kept in English as GitHub UI / format tokens.
4. `projects.offline` assumes {{time}} is a clock time («de las {{time}}»); wrong if it is a date.
