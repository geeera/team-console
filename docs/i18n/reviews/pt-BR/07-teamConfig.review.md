# Review: 07-teamConfig (pt-BR)

Overall the translation was strong; no meaning errors or omissions found vs ref/en. Placeholders, plural groups (one / few=many=other), `caps.burn` = «Consumir backlog», «Retomar neste mês» quote, role names (PM, Devs, QA, Revisão, Segurança) and Settings/Equipe/predefinição/exceção/isenção/versão decisions all conform. Loanwords were already lower-case mid-sentence.

## Changes (key: old → new, reason)
- preset.hint.economy: «tarefas complexas» → «tarefas pesadas», one term per concept (matches role.name.dev-heavy, glossary leve/médio/pesado).
- preset.hint.recommended: same «complexas» → «pesadas».
- preset.confirmModels: «{{n}} modelos mudam. …» → «Modelos que mudam: {{n}}. …», breaks for n=1 (key not plural-keyed).
- conflict.show: «Ver as alterações dela» → «Ver as alterações da outra pessoa», «dela» assumed the gender of {{who}}.
- conflict.theirs: «Alterações dela: versão {{n}}» → «Alterações da outra pessoa: versão {{n}}», same.
- import.note.never-as-code: «não é suportado; importado como “somente código”» → «não é aceito; importado como “Somente código”», calque «suportado»; quote aligned to rules.gate.code.
- rules.paths.lastOne: “somente código” → “Somente código”, quote identical to rules.gate.code.
- rules.cost.batchStatus: «não suportada» → «sem suporte», calque.
- import.same: «O arquivo coincide com os seus ajustes.» → «O arquivo é igual aos seus ajustes.», stiff.
- import.failed.rate-limited: «Importações demais seguidas.» → «Muitas importações seguidas.», unnatural.
- budget.waivedBody: «Gasto {{spent}} de» → «Gasto: {{spent}} de», readability.

## Unverified for a native speaker
- Capitalised “Somente código” mid-sentence in two strings: done only to satisfy the «identical to its label» rule; a native may prefer relaxing the rule to case-insensitive.
- history.showRaw / hideRaw «Mostrar bruto / Ocultar bruto»: terse; «dados brutos» would be clearer but longer.
- «assinatura pessoal» for “consumer subscription” (access.risk) and «Consumir backlog» semantics are glossary-fixed.
- «Redator» (scribe), «Orquestrador», «funções de liderança» (lead roles), «Tentar de novo».
- access.blocked «Mude os runners primeiro»: refers to the section titled «Runners».
