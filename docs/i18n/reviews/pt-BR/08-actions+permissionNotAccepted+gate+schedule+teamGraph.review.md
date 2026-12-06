# Review: pt-BR chunk 08

## Changes
- `actions.lead`: «Os jobs de {{project}} vão rodar no seu repositório {{repo}} no GitHub Actions, então você não precisa manter uma máquina ligada. No GitHub são até três passos; o resto o console verifica sozinho.» → «Os jobs de {{project}} vão rodar no seu repositório {{repo}} no GitHub Actions, então você não precisa manter um computador ligado. No GitHub são até três passos; o resto o console verifica sozinho.» (cross-chunk term «computador» instead of «máquina»)
- `actions.row.sub.off`: «Jobs no seu repositório, sem precisar de máquina sua» → «Jobs no seu repositório, sem precisar de um computador seu» («computador»)
- `actions.row.title`: «Rodar no GitHub Actions» → «Executar no GitHub Actions» (align with actions.title; one verb for run)
- `actions.switch.title`: «Rodar jobs no GitHub Actions» → «Executar jobs no GitHub Actions» (one verb for run (executar), as in chunk 05)
- `actions.err.forbidden.title`: «O dono da conta configura o GitHub Actions» → «O proprietário da conta configura o GitHub Actions» (glossary: Owner = Proprietário)
- `actions.err.forbidden.body`: «Peça que ele abra esta página. Com o seu acesso não é possível verificar o repositório.» → «Peça para ele abrir esta página. Com o seu acesso, não é possível verificar o repositório.» (more natural BR phrasing)
- `actions.err.rate`: «Verificação feita com frequência demais. Você poderá verificar de novo às {{time}}.» → «Você verificou com muita frequência. Tente de novo às {{time}}.» (calque «feita com frequência demais»)
- `actions.pr.err.offline`: «Você está offline. Nenhum PR foi aberto; tente de novo quando voltar a ficar online.» → «Você está offline. Nenhum PR foi aberto; tente de novo quando estiver online.» (smoother)
- `actions.pr.restore`: «Abrir PR que restaura o arquivo» → «Abrir um PR que restaura o arquivo» (article)
- `actions.err.offline0`: «Você está offline. O repositório só pode ser verificado quando você voltar a ficar online.» → «Você está offline. O repositório só pode ser verificado quando você estiver online.» (smoother)
- `actions.file.protected`: «Se {{branch}} estiver protegida, o GitHub oferece criar uma branch e um PR; faça o merge dele.» → «Se {{branch}} estiver protegida, o GitHub oferece a opção de criar uma branch e um PR; faça o merge dele.» (natural phrasing)
- `gate.outcome.unjudged`: «Sem análise» → «Não avaliado» (clearer pair with Passou / Não passou)
- `gate.unjudged`: «O gate não conseguiu analisar este PR: não foi possível ler sua política. Um PR assim não passa.» → «O gate não conseguiu avaliar este PR: não foi possível ler sua política. Um PR assim não passa.» (consistent with «Não avaliado»)
- `gate.switch.lead`: «Qual gate decide se os PRs deste projeto podem passar por merge.» → «Qual gate decide se os PRs deste projeto podem ser mesclados.» («passar por merge» calque)
- `gate.switch.window.progress`: «PRs com merge sem divergência: {{prs}} de {{minPrs}} · dias: {{days}} de {{minDays}}» → «PRs mesclados sem divergência: {{prs}} de {{minPrs}} · dias: {{days}} de {{minDays}}» («com merge» → state «mesclado»)
- `gate.verdicts.current`: «head atual» → «commit atual» («head» is not a Portuguese/loanword term; means head commit)
- `gate.verdicts.stale`: «head antigo» → «commit anterior» (same)
- `gate.verdicts.changes-requested`: «Alterações pedidas» → «Alterações solicitadas» («pedidas» less natural; matches «Revisões solicitadas» in chunk 06)
- `teamGraph.gate.changes`: «alterações pedidas» → «alterações solicitadas» (same)
- `schedule.outcome.late`: «o horário de início já tinha passado há mais de 30 minutos» → «o horário de início tinha passado há mais de 30 minutos» (redundant «já … há»)
- `schedule.line.skipped`: «O início agendado de {{day}} às {{at}} foi ignorado: {{reason}}» → «O início agendado em {{day}} às {{at}} foi ignorado: {{reason}}» (EN «on {{day}}»)
- `schedule.dayFull.mon`: «Segunda-feira» → «segunda-feira» (glossary: weekday names lower-case (used mid-sentence))
- `schedule.dayFull.tue`: «Terça-feira» → «terça-feira» (glossary: weekday names lower-case (used mid-sentence))
- `schedule.dayFull.wed`: «Quarta-feira» → «quarta-feira» (glossary: weekday names lower-case (used mid-sentence))
- `schedule.dayFull.thu`: «Quinta-feira» → «quinta-feira» (glossary: weekday names lower-case (used mid-sentence))
- `schedule.dayFull.fri`: «Sexta-feira» → «sexta-feira» (glossary: weekday names lower-case (used mid-sentence))
- `schedule.dayFull.sat`: «Sábado» → «sábado» (glossary: weekday names lower-case (used mid-sentence))
- `schedule.dayFull.sun`: «Domingo» → «domingo» (glossary: weekday names lower-case (used mid-sentence))
- `teamGraph.tier.dev`: «padrão» → «médio» (cross-chunk tier label «médio» (chunk 04))
- `teamGraph.state.idle`: «ocioso» → «livre» (ref «свободна»; «ocioso» is stiff/negative)
- `teamGraph.state.idlePlural`: «ociosos» → «livres» (same)
- `teamGraph.state.working`: «{{n}} em ação» → «{{n}} em curso» («em ação» calque; «em curso» = board in-progress)
- `teamGraph.state.workingQueued`: «{{running}} em ação · {{queued}} na fila» → «{{running}} em curso · {{queued}} na fila» (same)
- `teamGraph.state.waitingYou`: «aguarda você» → «aguardando você» (consistent with «Aguardando você»)
- `teamGraph.state.lost`: «{{n}} perdido(s)» → «perdidos: {{n}}» (not a counted group in ref; neutral wording replaces «perdido(s)»)
- `teamGraph.hero.working`: «em ação» → «em curso» (same as state.working)
- `teamGraph.details.running`: «em ação» → «em curso» (same)
- `teamGraph.merge.mergedRun`: «merges nesta execução: {{n}}» → «mesclados nesta execução: {{n}}» («merges» → state «mesclados»)
- `teamGraph.merge.mergedToday`: «merges hoje: {{n}}» → «mesclados hoje: {{n}}» (same)

## Checked, no change
- Quoted labels in actions.access.* («Equipe», «Como a equipe acessa o Claude», «Chave de API») match chunk 07 keys.
- Plural groups (actions.sum.*, actions.switch.blocked) keep four keys; singular in `one`, same text in few/many/other.
- `{{params}}` intact; loanwords lower-case mid-sentence.

## Unverified for a native speaker
- «em curso» (European-leaning but fixed by the glossary for in-progress) in graph chips; «em andamento» is the alternative.
- «livre» for idle nodes (ref: «свободна»).
- «Não avaliado» vs «Sem análise» for gate outcome (picked the former).
- «commit atual / commit anterior» for verdict head labels.
- «Atualização» chip for «Update available» (kept, short).
- «Desligado/Ligado» vs «Ativado/Desativado» mix for on/off switches (kept as in source).
