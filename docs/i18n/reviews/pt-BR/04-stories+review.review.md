# Review: 04-stories+review (pt-BR)

31 strings changed (318 total, keys unchanged, valid JSON).

## Changes (key: old → new, reason)
- stories.card.title: «Aceitar…» → «Aprovar o design kit…»: approve = Aprovar.
- stories.card.seal: «No lançamento» → «Para lançamento · 16/10»: meaning "to release".
- stories.card.minimalBody: «assinatura» → «legenda» (caption).
- stories.field.reasonLabel: «Motivo da recusa» → «Motivo da rejeição»: reject = Rejeitar.
- stories.field.searchLabel: «Buscar por nome» → «Filtrar por nome» (en: Filter).
- stories.list.repoSeeWhy: «Por quê» → «Ver motivo» (button, infinitive).
- stories.sheet.runNotConfigured: wrong meaning and a quote not matching its key → «Executar agora não está configurado para o QA…».
- stories.sheet.linkTitle / linkOpen: «Veja…» → «Ver o design primeiro»: infinitive button/heading.
- stories.sheet.taskName: «Nome» → «Título»: aligned with quickTask.title in chunk 06.
- stories.statusCard.errorBody: comma splice → «…dispositivo e nada foi salvo.»
- stories.recommendation.choice / long: «começamos» → «começar»; long: rewrote «branch ativa exige rebase» → «manter a branch viva custa um rebase…».
- stories.receipt.meta / longMeta: «em seu nome» → «registrado como proprietário» (recorded as owner).
- stories.countBadge.answer: «Responder a uma» → «Responder a uma pergunta» (dangling noun).
- stories.stat.ciAction: «Abrir PR» → «Abrir PRs».
- stories.meter.done: «{{done}} de {{total}} concluídas» → «Concluído: {{done}} de {{total}}»: avoids a gender assumption about the counted noun.
- stories.checkRow.long: invented «à esquerda» removed.
- stories.choice.morning: «Até de manhã» → «Até amanhã de manhã (9:00)» (unnatural).
- stories.choice.urgentHint: «release» → «lançamento» (decision).
- stories.choice.backlogHint: vague «você a coloca no plano depois» → «Sem sprint: planeje depois.»
- stories.tabs.dialogs: «Diálogos pela altura da tela» → «Diálogos se ajustam à tela».
- stories.ledger.bug, stories.segmented.bug, bugHint: «Erro» → «Bug»: aligned with chunk 00 («Bug») and chunk 06 kindHint.bug («Bug — …»).
- stories.ledger.longLabel: «verificação» → «revisão» (review = Revisão).
- review.lead, listLabel, emptyTitle, emptyHint: plural «Designs», «layout» → «design» (one term), natural phrasing.

## Cross-chunk notes
- Feature kind: chunk 06 and this chunk both use «Funcionalidade»: no mismatch.
- Bug kind: this chunk used «Erro» but chunks 00 and 06 use «Bug»; fixed here.
- Quoted labels checked: “Projetos”, “Perguntas”, “Precisa da sua atenção” match their keys. «Executar agora» is quoted nowhere in this chunk now.
- Lane cells: Em curso (8), QA, Concluído (9), Vazio, Aprovado (8), Bloqueios (9): all ≤ 10.
- Loanwords scanned mid-sentence: all lower-case (sprint, demo, freeze, branch, rebase, merge, runner, backlog, PM, QA).
- Plurals: this chunk has only {{n}}/{{date}} params, no counted groups.

## Unverified for a native speaker
- «Em curso» vs «Em andamento» for the lane/status (glossary mandates «Em curso» for the lane; stat/ciChip use «Em andamento»).
- «Mesa limpa. A equipe está trabalhando» (desk metaphor).
- «Bundle inicial de até 500 kB» and «Feed infinito de histórias».
- «a equipe costuma dar conta de 8» (colloquial register).
- «Para lançamento» as a card seal.
- «horário de Kiev» (Kyiv spelling preference).
