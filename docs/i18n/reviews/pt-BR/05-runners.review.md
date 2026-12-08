# Review: 05-runners (pt-BR)

Overall: faithful, natural Brazilian Portuguese; terminology consistent (conectar / revogar / computador / execução / Ajustes / Equipe). 12 strings changed, all keys, `{{params}}` and plural groups (one vs few/many/other) intact; JSON valid.

## Changes
- runners.card.suspect.new-country: "o runner se conectou a partir de um novo país" → "o runner acessou o console a partir de um novo país". "conectar" is reserved for enrolling a runner; the original read as if it had been enrolled.
- runners.enroller.itemAudit: "log de auditoria" → "registro de auditoria" (glossary uses «registro»).
- runners.wizard.slow.log: "Log do serviço" → "Registro do serviço" (same).
- runners.wizard.command.linux.title: «{{name}}» → “{{name}}” (guillemets in the string; the glossary says typographic quotes “…”).
- runners.wizard.confirm.takenA: "Toque em “Rejeitar”" → "Escolha “Rejeitar”" (the screen is also used on desktop; label unchanged and identical to confirm.reject).
- runners.wizard.slow.stopped: "toque em “Reverificar”" → "use “Reverificar”" (same; label identical to slow.recheck).
- runners.wizard.approved.body: "pedir que você entre no Claude, e o login abrirá no navegador" → "pedir que você entre no Claude pelo navegador"; "O terminal" → "O Terminal" (clumsy and the macOS app name).
- runners.wizard.confirm.compareTitle, compareBody, takenQ; runners.wizard.err.changed; runners.wizard.live.bound: "terminal" → "Terminal" where en names the macOS app «Terminal» (consistent with command.title and the other Mac-flow strings; the Linux flow keeps generic "terminal").

## Checked, left as is
- Quoted labels: “Somente selecionados”, “Projetos”, “Rejeitar”, “Reverificar”, “Online”, “Sobre Este Mac”, “Chip”, “Processador”, “Pronto” all match their own keys. Apple wording (Menu Apple → Sobre Este Mac; Ajustes › Runners) conforms.
- Loanwords (runner, job, setup, branch, release, checksum, log) are lower-case mid-sentence; no capitalised ones found.
- Withdraw and revoke both use «revogar» (ru uses «отозвать» for both, so the mapping is one-to-one).
- «Alocação», «Vincular a mim», «Reverificar» judged acceptable and short (same length as the English).
- Plurals: `one` singular, few/many/other identical, in all counted groups.

## Unverified for a native speaker
- “somente no seu computador” (runners.policy.note, runners.dispatch.actionsHint): quotes a label ("own machine only") that is not a key in any pt-BR file; verify against the real GitHub label (needs:local / rótulos) in the other chunk.
- «Alocação» for "placement" (the Brazilian reader may prefer «Distribuição»; kept for consistency with the already used term).
- «Vincular a mim» for "Claim as mine" (alternative: «Assumir como meu»).
- «Ainda não visto» / «Visto pela última vez» for never-seen / last-seen (alternative: «Nunca visto»).
- «Requer atenção» for "Needs a look", «Considerar o principal indisponível» for "offline".
- «Revogar» for withdrawing a code or request (could read stronger than «Cancelar»).
