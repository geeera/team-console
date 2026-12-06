# env review (pt-BR)

## Changes made
- `console.lead`: «Secrets e variáveis do próprio console: Workers, GitHub, execução local. O console não mostra nem guarda os valores.» → «Segredos e variáveis do próprio console: Workers, GitHub, execução local. O console não mostra nem guarda os valores.» — term: «secret» → «segredo» (glossary silent; brief default; matches 02-settings, 05-runners)
- `project.lead`: «Secrets de {{project}}: o que está definido e como definir o que falta. O console não mostra nem guarda os valores.» → «Segredos de {{project}}: o que está definido e como definir o que falta. O console não mostra nem guarda os valores.» — term: «secret» → «segredo» (glossary silent; brief default; matches 02-settings, 05-runners)
- `project.err.forbidden.title`: «Os secrets do projeto são definidos pelo operador do console» → «Os segredos do projeto são definidos pelo operador do console» — term: «secret» → «segredo» (glossary silent; brief default; matches 02-settings, 05-runners)
- `project.entry.sub`: «{{env}} · secrets do projeto» → «{{env}} · segredos do projeto» — term: «secret» → «segredo» (glossary silent; brief default; matches 02-settings, 05-runners)
- `group.github-secrets.title`: «Secrets de ambiente do GitHub» → «Segredos de ambiente do GitHub» — term: «secret» → «segredo» (glossary silent; brief default; matches 02-settings, 05-runners)
- `group.repo.title`: «Secrets do repositório» → «Segredos do repositório» — term: «secret» → «segredo» (glossary silent; brief default; matches 02-settings, 05-runners)
- `g.kind.secret`: «Secret» → «Segredo» — term: «secret» → «segredo» (glossary silent; brief default; matches 02-settings, 05-runners)
- `g.place.github-secrets`: «Secret de ambiente {{env}} do GitHub» → «Segredo de ambiente {{env}} do GitHub» — term: «secret» → «segredo» (glossary silent; brief default; matches 02-settings, 05-runners)
- `g.place.repo`: «Secret do repositório» → «Segredo do repositório» — term: «secret» → «segredo» (glossary silent; brief default; matches 02-settings, 05-runners)
- `project.list.and`: « e » → « ou » — grammar: negative sentence («nada em A ou B»); matches en «or»
- `sum.other`: «Este é o console de {{this}}. O que está definido em {{env}} aparece no console de {{env}} ou com um comando no seu computador:» → «Este é o console {{this}}. O que está definido em {{env}} aparece no console de {{env}} ou com um comando no seu computador:» — grammar: «de {{this}}» broke with «este console» (de+este); no preposition works for name
- `sum.checkedAt`: «Verificado às {{time}}» → «Última verificação: {{time}}» — «às {{time}}» is wrong for 1h («à 1h»); neutral label
- `g.checkedAt`: «Verificado às {{time}}» → «Última verificação: {{time}}» — same
- `group.github-vars.hint`: «Verificado no Worker: o valor chegou a ele com o último deploy.» → «Verificado pelo Worker: o valor chegou a ele no último deploy.» — preposition naturalness
- `st.unseen`: «Invisível daqui» → «Não visível aqui» — shorter/natural chip, parallel to «Não definido»
- `err.rate`: «Verificações demais seguidas. Verifique de novo depois de {{time}}.» → «Verificações demais em sequência. Tente de novo depois de {{time}}.» — less calqued; clearer imperative
- `g.close`: «Fechar a instrução» → «Fechar as instruções» — «instrução» singular is a calque; «instruções» used elsewhere
- `g.ruOnly`: «O texto da instrução por enquanto só em russo.» → «O texto das instruções está, por enquanto, só em russo.» — natural syntax
- `g.gotchas`: «Pegadinhas» → «Atenção» — colloquial «Pegadinhas» → short neutral heading
- `g.impact`: «O que quebra sem ele» → «O que deixa de funcionar sem ele» — «quebra» too colloquial
- `g.notFound.title`: «Não há esse ajuste em {{env}}» → «Esse ajuste não existe em {{env}}» — calque «Não há esse»

## Unverified for a native speaker
- `entry.missing` «Faltam: {{n}}» kept: reads oddly for n=1 («Faltam: 1»); alternative «Não definidos: {{n}}» is longer for a chip.
- `sum.other` {{this}}: ref/en use it as a name («Este é o console {{this}}»); if it is ever «este console», the sentence reads oddly in all languages.
- `sum.checkedAt`/`g.checkedAt`: «Última verificação: {{time}}» assumes {{time}} is a formatted clock time.
- `err.offline` «o estado de {{time}}» and `err.rate` «depois de {{time}}» assume a time, not a duration.
- «segredo» vs loanword «secret»: other chunks mix both (08 uses «secret»); needs a project-wide decision.
- «ajuste» for «настройка» (per glossary «Ajustes»); «Atenção» as pitfalls heading.
