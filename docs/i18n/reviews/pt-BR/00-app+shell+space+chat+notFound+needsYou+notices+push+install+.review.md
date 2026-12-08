# Review: chunk 00 (pt-BR)

## Changes (14)
- chat.composer.placeholder: «Escrever ao PM de {{name}}» → «Mensagem para o PM de {{name}}» (natural placeholder)
- chat.typing: «PM digitando» → «O PM está digitando» (complete phrase)
- chat.paused: «A equipe não trabalha; suas mensagens aguardam.» → «A equipe não está trabalhando; suas mensagens ficam na espera.» (natural)
- needsYou.clear.title: «A mesa está limpa…» → «Nada pendente com você…» (calque of «Стол чист»)
- notices.kind.enrolled.title: «registrado» → «conectado» (cross-chunk: enrol = conectar)
- notices.body / widened.body / widened.bodyMore: «trabalham com o login» → «rodam com o login» (natural for runners)
- push.error.server: «se se repetir» → «se o problema persistir»
- install.card.hideSteps: «Ocultar passos» → «Ocultar etapas» (steps = etapa)
- answer.error.connectAction: «Conectar GitHub» → «Conectar o GitHub»
- answer.error.forbiddenHint: «não está conectada como proprietário» → «não entrou como proprietário» (avoids clash with «conectar» for GitHub/runners)
- board.ci.state.success: «CI aprovado» → «CI passou» (gate outcome passed = Passou)
- board.team.hint.noRunLog: «ainda não executou» → «ainda não fez nenhuma execução»

Checked and OK: loanword casing, quoted labels («Todos os projetos», «Aplicativo», «Ajustes → Notificações»), plurals (four keys), lane/stat labels ≤ 10 chars, {{params}}.

## Unverified for a native speaker
- push.install.s2 «Abrir como App da Web» (Apple iOS wording, from memory).
- board.error.permission-not-accepted.hint keeps GitHub UI paths in English (GitHub may show them localized).
- answer.confirm.goTitle «Liberar o lançamento?» / status «Liberado» vs button «Lançar» (two verbs for one action).
- shell.more «Mais {{n}}» (maybe «+{{n}}»).
- push.arrive.goneTitle «O #{{n}} não aguarda mais você».
