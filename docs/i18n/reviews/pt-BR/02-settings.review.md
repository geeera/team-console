# Review: 02-settings (pt-BR)

Overall the translation was accurate and natural; no meaning errors found. Placeholders, plural groups (four keys, singular in `one`) and quoted labels verified. Settings “App” section label (`settings.app.title`) = «Aplicativo», consistent with chunk 00 (`push.install.*`, `install.toast` quote “Aplicativo”).

## Changes (7 strings)
- settings.gh.idChanged.body: «toque em “Desconectar”» → «selecione “Desconectar”» (console is also used on desktop; en says "select").
- settings.gh.needConnect.lostBody, settings.add.refused.body, settings.step.unknownWhy: «toque em/Toque em» → «selecione/Selecione» (same reason).
- settings.step.events.title: «Eventos chegando» → «Eventos recebidos» (requested, more natural).
- settings.setup.readyWaiting.body: quote “Eventos chegando” → “Eventos recebidos” (must equal its target key).
- settings.breadcrumb: «Caminho» → «Trilha de navegação» (aria label for breadcrumb; «Caminho» is ambiguous with a file path).

Checked and kept: quotes “Desconectar”, “Verificar e adicionar”, “Verificar novamente”, “Aguardando você” (matches chunk 00); loanwords all lower case mid-sentence (setup, merge, PR, issues, branch); GitHub UI paths left in English as in the reference.

## Unverified for a native speaker
- «Tela de Início» capitalised (Apple pt-BR term) vs lower case.
- «contabiliza» (counts answers) in gh.none.body and step.owner.missing: natural enough but a native may prefer «considera».
- «Não verificável» (step.unknown) as a status chip.
- «Trilha de navegação» as aria label.
- «PM» kept as an abbreviation, not lower-cased.
