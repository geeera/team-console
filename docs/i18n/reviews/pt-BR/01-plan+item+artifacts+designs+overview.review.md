# Review: 01-plan+item+artifacts+designs+overview (pt-BR)

Overall the translation was already clean: register, glossary terms, plural keys, params, lane-name alignment and loanword casing all checked out. 3 strings changed.

## Changes made
- item.err.frozen.title: "O sprint está congelado até a demo" → "O sprint está em freeze até a demo" (freeze is a loanword per glossary; matches "freeze" used in other chunks).
- artifacts.partial.hint: "Toque em “Verificar de novo”…" → "Use “Verificar de novo”…" (en "Press"; "toque" is touch-only, console is also used on Mac). Quote still identical to artifacts.checkAgain.
- item.draft: "guardado neste dispositivo" → "salvo neste dispositivo" (consistent with Salvar/Salvo; more natural for saved data).

## Checked, no change
- Quoted labels: “Imagens” = designs.viewer.mode.images; “Verificar de novo” = artifacts.checkAgain; “Disponíveis no GitHub” = overview.repos.title; Concluído / Aprovar / Rejeitar / Quadro / Ajustes match other chunks.
- No capitalised loanwords mid-sentence; plural groups are consistent (one singular; few/many/other plural).

## Unverified for a native speaker
- "enxerga" (aplicativo enxerga o repositório) is colloquial; "vê" would be more neutral.
- "voltar a ficar online" reads slightly heavy; alternatives: "quando a conexão voltar".
- "checklist do proprietário" gender (a/o checklist) follows other chunks ("na checklist"); confirm project-wide.
- item.draftDrop "Excluir" (discard a draft) could be "Descartar".
- item.err.conflict.mine "Salvar a minha por cima" is terse; "Salvar a minha versão" is an option.
