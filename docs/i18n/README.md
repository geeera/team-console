# Interface languages (#782)

Russian (`ru`) is the reference copy; every other language is checked against it. The product is a paid,
multi-tenant console, so the copy is written for customers, not for the team.

## Where a language lives

| Surface | File | Enforced by |
|---|---|---|
| The list of languages | `libs/shared/contracts/src/lib/languages.ts` (`LANGUAGES`, `LANGUAGE_INFO`) | everything below derives from it |
| Console catalogue | `libs/console/shared/i18n/src/lib/locales/<lang>.json` + a line in `lazy-translation-loader.ts` | `catalogue-parity.spec.ts` |
| Environment copy | `libs/console/entities/environment/src/lib/copy/<lang>.json` + a line in `environment-copy.ts` | `environment-copy.spec.ts` |
| Push copy | `libs/worker/push/src/lib/copy.ts` `PUSH_COPY`, `apps/hooks/src/mapping/copy.ts` | typed `Record<PushLanguage, …>`: it does not compile without the language |
| Owner-request comment | `libs/shared/owner-grammar/src/lib/owner-request.ts` `HUMAN_LINES` | typed `Record<RequestLanguage, …>` |
| Language names, `Intl` locale | `LANGUAGE_INFO` | `languages.spec.ts` |

Not translated on purpose: `problem+json` `detail` (diagnostic, the console maps `type` to catalogue keys), the
plugin's protocol markers (`pt-owner-request`, section headings the parser reads), and the Russian-only
environment guide prose (the console shows `env.g.ruOnly` in every other language).

## Adding a language

1. Add the tag to `LANGUAGES` and an entry to `LANGUAGE_INFO` (native name, `Intl` locale).
2. Fix every compile error: each typed table above names what is missing.
3. Add `<lang>.json` for the catalogue and the environment copy. Same keys, same `{{params}}`, all four plural
   categories (`one/few/many/other`) on every counted key (`es`/`pt-BR`/`de` repeat a form where the language has
   fewer).
4. Fill the glossary column below first; translate from it.
5. Run the review pass (below), fix its findings, then `npx nx run-many -t test,lint -p console-shared-i18n,…`.
6. Screenshots of the key screens on the phone (390 px) and the Mac (1440 px) in the PR, checked for truncation;
   `board-compact.e2e.ts` loops over every language and fails on a wrapped button, chip, tab or tile label.

## Register

Formal address everywhere, like ru «вы»: uk «ви», de «Sie», es «usted», pt-BR «você», pl impersonal phrasing
(«Otwórz tablicę», not «Otwórz»).

## Translation workflow

- The translator (a model) gets the reference file, the glossary, the register and a one-line context per namespace,
  and writes the whole file. Counted keys are translated as a group.
- The reviewer is a separate session that sees only the reference, the translation and the glossary — never the
  translator's reasoning. It reports: meaning drift, wrong register, terms that disagree with the glossary,
  placeholders, plural forms, strings over ~130 % of the reference length. Findings are fixed before the PR; the
  review report goes in the PR body.
- A key left as the reference fails CI unless it is in `IDENTICAL_COPY_ALLOWED` (a product name or a path).

## Keeping languages in step

A new user-facing string is written in `ru` and `en` in the same PR. The other languages must catch up before the
release cut: the parity spec fails on a missing key, so a feature PR adds its keys to every language (the model
translates them with the glossary; the reviewer pass applies to the diff).

## Glossary

| Term (ru) | en |
|---|---|
| Ждут вас (needs-you list) | Needs you |
| Прогон команды | Team run |
| Раннер | Runner |
| Проект | Project |
| Спринт | Sprint (kept as `Sprint NN` in titles) |
| Доска | Board |
| Артефакты | Artifacts |
| Уведомления | Notices |
| Настройки | Settings |
| Команда (the agent team) | Team |

Language PRs add their column here; terms stay one-to-one across the catalogue.
