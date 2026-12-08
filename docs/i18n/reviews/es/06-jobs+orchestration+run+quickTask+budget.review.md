# Review 06-jobs+orchestration+run+quickTask+budget

Keys: 298
Fixes: 9

- jobs.kind.slot-dev: Slot de desarrollo → Slot de Dev (Slot de desarrollo too long vs 'Dev slot')
- jobs.kind.kickoff: Inicio del proyecto → Arranque (Inicio del proyecto exceeds 130% of 'Kickoff')
- jobs.state.claimed: Tomado por Runner → Tomado (Tomado por Runner: length and redundant with runner field)
- jobs.state.failed: Fallo → Fallido (participle, agrees with Finalizado/Cancelado)
- jobs.card.summary: Resultado → Resumen ('Summary', not 'Resultado')
- jobs.err.sessionExpired: La sesión ha caducado. Inicie sesión de nuevo. → Su sesión ha caducado. Inicie sesión de nuevo. ('Your session')
- orchestration.err.sessionExpired: La sesión ha caducado. Inicie sesión de nuevo. → Su sesión ha caducado. Inicie sesión de nuevo. ('Your session')
- run.cap: Una ejecución tiene hasta {{max}} pasos. → Una ejecución consta de hasta {{max}} pasos. (calque 'tiene')
- budget.raise.tooLow: El presupuesto debe superar lo ya gastado ({{spent}}), de lo contrario, el equipo seguirá en pausa. → El presupuesto debe superar lo ya gastado ({{spent}}); de lo contrario, el equipo seguirá en pausa. (comma splice)

Open questions:
- jobs.kind.audit «Auditoría de seguridad» is ~157% of 'Security audit'; kept for clarity.
- jobs.kind.burn uses «Consumir backlog» (canonical) though en is 'Burn-down'.
