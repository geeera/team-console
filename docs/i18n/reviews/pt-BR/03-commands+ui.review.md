# Review: 03-commands+ui (pt-BR)

Changes made (key: old → new). Reasons in the group headers.

Reasons: (a) issue = GitHub issue loanword, as chunks 00/01/02 (was «tarefa»); (b) team «recomenda»/«recomendação», as chunks 00/04 (was «sugestão»); (c) trigger = «gatilho» (was «execução»); (d) gender agreement with feminine «perguntas»; (e) meaning/naturalness fix; (f) cross-chunk term (rótulo, complexidade, PR, revisa).

- `commands.status.team`: Pausou sozinha: três execuções seguidas falharam → Pausa automática: três execuções seguidas falharam
- `commands.status.errB`: O GitHub não respondeu. Enquanto o status for desconhecido, os comandos ficam desativados: não se sabe, por exemplo, se o projeto está em pausa. → O GitHub não respondeu. Os comandos ficam desativados até o status ser conhecido; senão você poderia, por exemplo, pausar um projeto que já está em pausa.
- `commands.status.noLog`: A equipe ainda não criou o registro de execuções, então não há nada para pausar ou executar. Ele aparece após a primeira execução agendada. → A equipe ainda não criou o registro de execuções, então não há nada para pausar ou iniciar. Ele aparece após a primeira execução agendada.
- `commands.group.issues`: Tarefas → Issues
- `commands.why.notoken`: Não configurado: esta rotina não tem token de execução → Não configurado: esta rotina não tem token do gatilho
- `commands.setup.t`: Execução daqui não configurada: {{slots}} → “Executar agora” não está configurado para {{slots}}
- `commands.setup.b`: Planejamento, desenvolvimento e QA são rotinas separadas, cada uma com seu próprio token de execução. O console precisa de dois valores por rotina, definidos uma vez a partir de um computador; as execuções já configuradas continuam funcionando. → Planejamento, desenvolvimento e QA são rotinas separadas, cada uma com seu próprio token do gatilho. O console precisa de dois valores por rotina, definidos uma vez a partir de um computador; as execuções já configuradas continuam funcionando.
- `commands.setup.s1`: No Claude Code, abra as rotinas de {{name}}: {{slots}} — e adicione um gatilho de API a cada uma. O Claude mostra o token uma única vez, e o endereço do gatilho contém o id da rotina (trig_…). → No Claude Code, abra as rotinas de {{name}} ({{slots}}) e adicione um gatilho de API a cada uma. O Claude mostra o token uma única vez, e a URL do gatilho contém o id da rotina (trig_…).
- `commands.setup.warn`: Cole o token somente neste campo oculto — nunca no chat, em uma issue ou para um agente. Se ele vazar, gere outro no Claude Code: o antigo deixa de funcionar. → Cole o token somente neste campo oculto — nunca no chat, em uma issue ou para um agente. Se ele vazar, gere outro no Claude Code: o antigo deixa de funcionar.
- `commands.setup.s3`: Volte aqui e atualize o status — “Executar” ativa sozinho. → Volte aqui e atualize o status: o botão “Executar” é ativado sozinho.
- `commands.setup.copyToken`: Copiar o comando que salva o token de execução: {{slot}} → Copiar o comando que salva o token do gatilho: {{slot}}
- `commands.dialog.run_pm`: A equipe lê suas respostas, planeja o trabalho e prepara o design. → A equipe lê suas respostas, planeja o trabalho e prepara os designs.
- `commands.dialog.run_dev`: A equipe pega até duas tarefas do sprint. → A equipe pega até duas issues do sprint.
- `commands.dialog.run_qa`: A equipe verifica os PRs abertos e corrige o que encontrar. → A equipe revisa os PRs abertos e corrige o que encontrar.
- `commands.result.paused`: Desenvolvimento em {{name}} em pausa → Desenvolvimento pausado em {{name}}
- `commands.result.overlap`: {{slot}}: já há uma execução em andamento desde {{time}}. Não vamos iniciar outra. → {{slot}}: já há uma execução em andamento desde {{time}}. Nenhuma segunda execução será iniciada.
- `commands.result.requestedAlready`: {{slot}}: solicitada às {{time}}, ainda não está no registro. Não vamos iniciar outra antes de {{until}}. → {{slot}}: solicitada às {{time}}, ainda não está no registro. Nenhuma segunda execução será iniciada antes de {{until}}.
- `commands.error.badToken`: O Claude Code recusou o token de execução de “{{slot}}”: ele foi gerado de novo ou digitado errado. Salve {{secret}} novamente. Nada foi iniciado. → O Claude Code recusou o token do gatilho de “{{slot}}”: ele foi gerado de novo ou digitado errado. Salve {{secret}} novamente. Nada foi iniciado.
- `commands.error.notConfigured`: A execução de “{{slot}}” daqui não está configurada. Atualize o status para ver o que configurar. → “Executar agora” não está configurado para “{{slot}}”. Atualize o status para ver o que configurar.
- `commands.batch.approve`: Aprovar sugestões da equipe ({{n}}) → Aprovar recomendações da equipe ({{n}})
- `commands.batch.title`: Aprovar as sugestões da equipe? → Aprovar as recomendações da equipe?
- `commands.batch.titleAll`: Aprovar as sugestões da equipe em todos os projetos? → Aprovar as recomendações da equipe em todos os projetos?
- `commands.batch.body`: A equipe sugere aprovar estas, e nenhuma envolve dinheiro, lançamento, questão jurídica, acessos ou design. Desmarque o que você quiser decidir pessoalmente. → A equipe recomenda aprovar estas, e nenhuma envolve dinheiro, lançamento, questão jurídica, acessos ou design. Desmarque as que você quiser decidir pessoalmente.
- `commands.batch.rec`: Sugestão: {{c}} → A equipe recomenda: {{c}}
- `commands.batch.why.reject`: a sugestão é rejeitar: é preciso o seu motivo → a recomendação é rejeitar: é preciso o seu motivo
- `commands.batch.why.no-recommendation`: a equipe não deu sugestão → a equipe não deu recomendação
- `commands.batch.ownerSaid`: Aprovo a sugestão da equipe (em lote, {{n}}) → Aprovo a recomendação da equipe (em lote, {{n}})
- `commands.batch.done`: Aprovado: {{n}}. Registrado em seu nome. → Aprovadas: {{n}}. Registradas em seu nome.
- `commands.batch.partial.one`: Aprovado {{ok}} de {{n}}. Não registrado: {{ids}} — o GitHub não respondeu. Tente de novo: o que já foi registrado não será duplicado. → Aprovada {{ok}} de {{n}}. Não registrada: {{ids}} — o GitHub não respondeu. Tente de novo: o que já foi registrado não será duplicado.
- `commands.batch.partial.few`: Aprovados {{ok}} de {{n}}. Não registrados: {{ids}} — o GitHub não respondeu. Tente de novo: o que já foi registrado não será duplicado. → Aprovadas {{ok}} de {{n}}. Não registradas: {{ids}} — o GitHub não respondeu. Tente de novo: o que já foi registrado não será duplicado.
- `commands.batch.error.connect`: O GitHub não está conectado, ou há outra conta conectada: as respostas são escritas pela conta do proprietário do repositório. Conecte-a nos Ajustes e tente de novo. → O GitHub não está conectado, ou há outra conta conectada: as respostas são escritas pela conta do proprietário do repositório. Conecte-o nos Ajustes e tente de novo.
- `commands.demo.body`: A demo está marcada para {{date}}; o freeze é {{range}}, até o dia da demo inclusive: a equipe não pega tarefas novas e verifica o stage. → A demo está marcada para {{date}}; o freeze é {{range}}, até o dia da demo inclusive: a equipe não pega issues novas e verifica o stage.
- `commands.demo.freezeNow`: O freeze começa na hora: não serão mais pegas tarefas novas neste sprint. → O freeze começa na hora: a equipe não pegará mais issues novas neste sprint.
- `commands.demo.doneFreezeNow`: O freeze já começou: {{range}}. A partir da próxima execução, a equipe não pega tarefas novas. → O freeze já começou: {{range}}. A partir da próxima execução, a equipe não pega issues novas.
- `commands.next.after`: {{sprint}} começa após a demo de {{cur}} ({{date}}). As tarefas que não estiverem prontas para a demo ficam em {{cur}} até o PM movê-las. → {{sprint}} começa após a demo de {{cur}} ({{date}}). As issues que não estiverem prontas para a demo ficam em {{cur}} até o PM movê-las.
- `commands.next.now`: {{sprint}} começa hoje. O PM adiciona as tarefas nele no próximo planejamento. → {{sprint}} começa hoje. O PM adiciona issues a ele no próximo planejamento.
- `commands.next.hint`: Em geral, daqui a duas semanas. Freeze: {{range}} → O usual é duas semanas. Freeze: {{range}}
- `commands.snooze.dialog.urgentHint`: A equipe pausou sozinha, é preciso decidir sobre um lançamento. → Urgentes: a equipe pausou sozinha ou é preciso decidir sobre um lançamento.
- `commands.approve.title`: Aprovar sugestões da equipe → Aprovar recomendações da equipe
- `commands.approve.aria`: Aprovar sugestões da equipe: {{n}} → Aprovar recomendações da equipe: {{n}}
- `commands.ask.title`: Pedir algo ao PM sobre uma tarefa → Pedir algo ao PM sobre uma issue
- `commands.ask.aria`: Pedir algo ao PM sobre uma tarefa: escolher a tarefa → Pedir algo ao PM sobre uma issue: escolher a issue
- `commands.pick.title`: Sobre qual tarefa é o pedido? → Sobre qual issue é o pedido?
- `commands.pick.empty`: Não há tarefas abertas. → Não há issues abertas.
- `commands.pick.loading`: Carregando tarefas… → Carregando issues…
- `commands.pick.error`: Não foi possível carregar as tarefas do GitHub. Tente de novo. → Não foi possível carregar as issues do GitHub. Tente de novo.
- `commands.request.loading`: Lendo a tarefa no GitHub… → Lendo a issue no GitHub…
- `commands.request.loadError`: Não foi possível ler a tarefa no GitHub. Nada foi registrado; tente de novo. → Não foi possível ler a issue no GitHub. Nada foi registrado; tente de novo.
- `commands.request.declined`: O PM recusou seu último pedido: {{what}}. O motivo está na tarefa. → O PM recusou seu último pedido: {{what}}. O motivo está na issue.
- `commands.request.sprintHint`: O PM move a tarefa dentro dos limites do sprint. Se não houver espaço, ele diz o que teria de sair. → O PM move a issue dentro dos limites do sprint. Se não houver espaço, ele diz o que teria de sair.
- `commands.request.freeze`: Estamos em freeze: até a demo, o PM não adiciona nada ao sprint atual e responde na tarefa. → Estamos em freeze: até a demo, o PM não adiciona nada ao sprint atual e responde na issue.
- `commands.request.prioHint`: As tarefas não têm etiqueta de prioridade: a ordem dentro do sprint é do PM, que move esta tarefa no próximo planejamento. → As issues não têm rótulo de prioridade: a ordem dentro do sprint é do PM, que move esta issue no próximo planejamento.
- `commands.request.one`: Um pedido por vez: outro sprint ou uma posição na fila. Escolher um limpa o outro. O nível de complexidade e a gravidade do bug são definidos pela equipe; se estiverem errados, avise o PM. → Um pedido por vez: outro sprint ou uma posição na fila. Escolher um limpa o outro. A complexidade e a gravidade do bug são definidas pela equipe; se estiverem erradas, avise o PM.
- `commands.request.owner`: Será registrado na tarefa como um comentário seu. Só o PM altera o sprint e a ordem. → Será registrado na issue como um comentário seu. Só o PM altera o sprint e a ordem.
- `commands.request.doneDetail`: O PM lê o pedido no próximo planejamento e responde na tarefa. → O PM lê o pedido no próximo planejamento e responde na issue.
- `commands.request.conflict`: A tarefa mudou enquanto o formulário estava aberto: agora ela está em {{where}}. Os valores foram atualizados — confira e envie de novo. → A issue mudou enquanto o formulário estava aberto: agora ela está em {{where}}. Os valores foram atualizados — confira e envie de novo.
- `commands.request.closed`: A tarefa já foi fechada, não há o que pedir. Nada foi registrado. → A issue já foi fechada, não há o que pedir. Nada foi registrado.
- `commands.request.notIssue`: Isto é um pull request, não uma tarefa. Nada foi registrado. → Isto é um PR, não uma issue. Nada foi registrado.
- `commands.request.open`: Abrir a tarefa → Abrir a issue
- `commands.request.reads`: O PM lê o pedido no próximo planejamento e responde na tarefa: atende ou explica por que não. → O PM lê o pedido no próximo planejamento e responde na issue: atende ou explica por que não.
- `commands.batch.partial.many`: Aprovados {{ok}} de {{n}}. Não registrados: {{ids}} — o GitHub não respondeu. Tente de novo: o que já foi registrado não será duplicado. → Aprovadas {{ok}} de {{n}}. Não registradas: {{ids}} — o GitHub não respondeu. Tente de novo: o que já foi registrado não será duplicado.
- `commands.batch.partial.other`: Aprovados {{ok}} de {{n}}. Não registrados: {{ids}} — o GitHub não respondeu. Tente de novo: o que já foi registrado não será duplicado. → Aprovadas {{ok}} de {{n}}. Não registradas: {{ids}} — o GitHub não respondeu. Tente de novo: o que já foi registrado não será duplicado.
- `commands.batch.partial.many/other`: synced to the `few` text (plural keys must match).
- `commands.banner.budgetRest`: «Nenhuma tarefa nova será iniciada» → «Nada de novo será iniciado» (en: nothing new starts; not tied to «tarefa»).
- `commands.dialog.resumeBudget`: «não ficar abaixo do orçamento … nenhuma tarefa nova» → «estiver no limite do orçamento … nada de novo» (meaning fix: spend AT the budget).

Checked and unchanged: keys, `{{params}}`, plural groups (four keys), quoted labels («Executar agora», «Executar», «Retomar neste mês», «Aguardando você» match their keys/chunks), no capitalised loanwords mid-sentence (PM/QA are acronyms), Ajustes/Equipe/execução/Registro de execuções/Silenciar/Reagendar, date placeholder DD.MM.AAAA mirrors ref ДД.ММ.ГГГГ.

## Unverified for a native speaker
- Date placeholder `DD.MM.AAAA`: mirrors the ref's dotted shape; Brazilian users usually type DD/MM/AAAA (check that the parser accepts what the hint says).
- «issue» (feminine, «a issue») vs «tarefa»: chosen for cross-chunk consistency; confirm the team accepts the loanword for customers.
- «Pausa automática» / «pausou sozinha» for the team self-pause; «Silenciar» for snooze.
- «Urgentes: a equipe pausou sozinha ou…» snooze hint: expanded slightly to read as examples of urgent notifications (en/ru are a bare comma list).
- Fixed English-only GitHub path in `commands.error.permissionNotAccepted` kept in English on purpose (GitHub UI labels).
- «Aprovadas»/«Registradas» assume the counted items are questions (feminine).

