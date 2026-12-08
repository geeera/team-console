# Review: pt-BR chunk 06

## Changes made
- `jobs.tile.paused.rate-limit`: «Limite de taxa até {{time}}» → «Limite de requisições até {{time}}»
- `jobs.availability.pausedUntil.rate-limit`: «O runner está em pausa até {{time}}, por limite de taxa.» → «O runner está em pausa até {{time}}, por limite de requisições.»
- `jobs.runNow.hint`: «Revisão e chat com o PM são iniciados em seus próprios lugares: em um PR e na seção “Chat”.» → «A revisão e o chat com o PM começam em outros lugares: em um PR e na seção “Chat”.»
- `jobs.err.offline`: «Sem rede. Nada foi iniciado — tente novamente quando voltar a ficar online.» → «Sem rede. Nada foi iniciado — tente novamente quando a conexão voltar.»
- `orchestration.err.offline`: «Sem rede. Nada mudou — tente novamente quando voltar a ficar online.» → «Sem rede. Nada mudou — tente novamente quando a conexão voltar.»
- `jobs.none.whyBody`: «Uma assinatura do Claude é pessoal: quem a possui responde pelo trabalho que ela faz. Por isso, um runner em uma assinatura só assume projetos de outro proprietário quando o dono dele os adiciona de propósito.» → «Uma assinatura do Claude é pessoal: quem a possui responde pelo trabalho que ela faz. Por isso, um runner em uma assinatura só assume projetos de outro proprietário quando o proprietário do runner os adiciona de propósito.»
- `quickTask.kindHint.feature`: «Feature — algo novo ou uma mudança no que já existe.» → «Funcionalidade — algo novo ou uma mudança no que já existe.»
- `quickTask.kindHint.chore`: «Manutenção — conservação: dependências, build, limpeza.» → «Manutenção — trabalho sem mudança visível: dependências, build, limpeza.»
- `quickTask.sprint.freezeChip`: «freeze» → «Freeze»
- `quickTask.sprint.error`: «Não foi possível carregar os sprints: por enquanto ela só pode ir para o backlog.» → «Não foi possível carregar os sprints: por enquanto a tarefa só pode ir para o backlog.»
- `budget.error.stale`: «As configurações da equipe acabaram de mudar. Tente novamente para salvar sobre a nova versão.» → «A configuração da equipe acabou de mudar. Tente novamente para salvar sobre a nova versão.»

Reasons (brief): rate limit wording (x2); runNow.hint reworded (calque «em seus próprios lugares»); offline texts «voltar a ficar online» → «a conexão voltar» (calque); whyBody «dono» → «proprietário» (one term); kindHint.feature aligned with «Funcionalidade» (chunk 04); kindHint.chore aligned with chunk 04's wording («conservação» was odd); freezeChip capitalised as a label start; sprint.error ambiguous «ela» made explicit; budget.error.stale «configurações» → «configuração» (Settings = Ajustes).

Checked, no change: budget.stop.resume is exactly «Retomar neste mês» and the quotes in chunks 00, 03, 07 match; quoted labels “Executar”, “Chat”, “Todos os projetos da conta”, “Abrir Ajustes › Runners” match their keys; plurals (no counted keys here); params intact; loanwords lower-case mid-sentence; jobs.state.claimed kept as «Assumido pelo runner».

## Unverified for a native speaker
- «Limite de requisições» vs «Limite de taxa» for rate limit.
- «Assumido pelo runner» (alternative «Pego pelo runner» is more colloquial).
- quickTask.kindHint.bug uses «Bug —»; chunk 04 uses «Erro» for the same kind label (segmented.bug / bugHint): cross-chunk inconsistency to resolve (the brief says «Bug»).
- «Freeze» chip capitalisation, «Etapa da equipe» for orchestrate kind, «Consumir backlog» as a job kind label.
