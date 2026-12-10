# Owner questions — the canonical format

Defined by #1321; #1323 (one-tap decisions) builds on it. The reader is `ownerQuestionsOf` in
`libs/shared/owner-grammar` and its cases are `libs/shared/owner-grammar/fixtures/owner-questions.json`. The plugin's
reader must replay those cases.

## Where the questions go

A role that needs the owner to decide something writes the questions **into the issue body**, under a level-2 or
level-3 heading `## Questions for the owner` (in Russian, `## Вопросы владельцу`). It also posts the same text as an
issue comment, so the owner gets a notification and the thread keeps its history. The issue gets `needs:owner` and the
matching `owner:<category>` label (`money`, `scope`, `release`, `access`, `legal`, `design`).

The console reads only the body: «Ждут вас» reads every project on one request, within the Workers Free plan's 50
subrequests, so it cannot also read each issue's comments. A question that exists only in a comment, a design doc, an
ADR, a UX spec or a PR body is not shown.

## Format

```markdown
## Questions for the owner

**Q1. Which storage do we use?**
- (a) Cloudflare R2, free up to 10 GB (recommended)
- (b) Self-hosted SeaweedFS

**Q2. Who can answer from the phone?**
- (a) The owner only (recommended)
- (b) The owner and an approver

**Your answer:** `/approve` takes every recommended option; to choose differently add one line per question after it,
for example `Q2: b`; `/reject why` drops it.
```

Rules (the reader fails closed: a section that breaks one is `invalid` and the console shows the item as it did
before, never a guess):

- The questions are numbered `Q1`, `Q2`, … with no gaps (`Q1.`, `Q1:` or `Q1)`; bold is optional). At most 20.
- Each question has 2–8 options as list items `- (a) …`, `- (b) …`, lettered from `a` with no gaps.
- Exactly one option per question ends with the marker `(recommended)`, `(рекомендую)` or `(рекомендуем)`. A dash
  before the marker is allowed.
- No other text in the section may mention a recommendation, for example "not recommended", a marker in the middle
  of a line, or "we recommend (a)" in the question. Each of these voids the section.
- No invisible characters (zero-width, bidi controls, combining marks, control characters).
- No word that mixes Latin and Cyrillic letters ("rеcommended" with a Cyrillic «е», "Dockеr"): such a look-alike
  voids the section the same way. Latin and Cyrillic words side by side ("API-ключ S3") are fine.
- A question has at most 1,000 characters and an option at most 500.
- Prose before `Q1` is an introduction. A line that is not a question or an option continues the question or its last
  option. The `**Your answer:**` line is skipped.
- The section ends at the next heading of its level or higher. Headings inside code fences or HTML comments do not
  count, and only the first section is read.

## How the owner answers

- `/approve` takes the recommended option of every question.
- After `/approve`, one line per question answered differently: `Q2: b` (#1323 records these from the console).
- `/reject why` drops the whole set.

An answered question loses `needs:owner`. The body section may stay: without the label the item leaves «Ждут вас».

### The record the console writes (#1323)

An answer given on the card's options is written as one comment that records the whole decision, so it never needs
the issue body again (`decisionComment` in `@shared/owner-grammar`; `fixtures/owner-decisions.json` pins the bytes,
and the plugin's reader replays it):

```
/approve — owner (2026-12-10, team console): «Ответить так. Давайте сначала без approver»
Q2: b

- Q1. Which storage do we use? → (a)
  - (a) Cloudflare R2, free up to 10 GB — recommended
  - (b) Self-hosted SeaweedFS
- Q2. Who can answer from the phone? → (b)
  - (a) The owner only — recommended
  - (b) The owner and an approver

<!-- pt-owner-decision {"n":2,"rev":"<64 lowercase hex>","v":1} -->
```

- The head line is a plain `/approve` to every reader of commands: `— owner (`, the UTC date, `, team console`
  (`, push` when answered from a notification), `): «`, the owner's words on one line, `»`.
- One `Qn: x` line per question answered other than recommended, right after the head line, in order. None when every
  answer is the recommended one.
- The summary lists every question with all its options as the card showed them (one-line plain text), the chosen
  letter after `→`, and ` — recommended` on the team's option.
- The marker binds the record to the **revision** of the questions: the SHA-256 of their canonical reading (number,
  text, each option's letter, text and recommendation, in NFC). `ownerDecisionOf` reads it back; a `Qn: x` line, the
  summary and the marker that disagree make the record invalid, never a guess.
- A `/reject why` on an option card keeps the plain `/reject` comment and is bound to the revision as well.
- A money, legal, access or release question (`owner:*`) is confirmed by the owner in a second step before the console
  writes it. The server enforces it: a plain `/approve` (no bound decision) on such an option card is refused.
- In console-tracker mode the decision row holds the same record: `questions`, `revision`, the category, and the
  owner's words verbatim in `text`. A reject binds the revision too.

### Asking again

The console answers a set of questions once per revision. To ask the owner again, **change the questions in the body**
(new wording, another option or another recommendation make a new revision). Re-posting the identical set is refused as
«already answered»; the owner sees the earlier answer instead. This holds on every path: one answer, the batch
approval, and the console tracker, where a database index also keeps two racing answers to one revision apart.

## What the console does with it

- A `needs:owner` issue (or console-tracker item) written by the team whose body has a valid section is a **question**
  in «Ждут вас»: its card lists each question with its options and marks the recommended one. It is answered with
  «Утвердить» or «Отклонить», not «Готово». Without a valid section it stays an action item answered «Готово».
- An outsider's issue (`isTrustedAuthor`) or an imported tracker row never has its body read: only its labels decide.
- The answer route, the batch route, the tracker's decisions route and the task screen all use the same rule
  (`itemSectionOf`). The dev/stage service identity never answers such an item (`service-protected-item`, `question`).
