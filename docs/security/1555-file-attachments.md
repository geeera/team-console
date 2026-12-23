# Threat model — file attachments (#1555, ADR 0016)

An addition to `309-threat-model.md`. The new asset is private files: screenshots and recordings that can show credentials,
personal data and unreleased work. New boundary: untrusted bytes → R2 → the owner's browser and the job sandbox.

## What must hold

1. A file is reached only through the api Worker, by a person who may read its project's items, or by a live job of that
   project on a runner of the project's own account.
2. No uploaded byte runs as a document or script on the console's origin.
3. Nothing in a file, its name or its metadata authorises an action.
4. No account can push the environment past its byte cap or its daily R2 operations, so nothing is billed unasked.
5. A deleted file is gone from R2, and a failure to delete is visible.

| # | Threat | STRIDE | Mitigation | Residual |
| - | ------ | ------ | ---------- | -------- |
| F1 | Another account or project reads a file by its id | I | Every route goes through the scoped project lookup; one SQL fragment holds the reader rule for people, unsent files and jobs; unknown, foreign, unlinked-to-you and deleted are one 404. The bucket is private, the key is never sent. Route inventory and matrix specs cover each route | Low |
| F2 | A job reads files it has no business with | I | A job reads a file only through a link to an item or comment of its project; files linked only to the chat need `jobs.kind = 'chat'` and a live state, judged in SQL and never by the `pm` role that the chat's matrix rows use. An unsent file is its uploader's alone | Low-medium: the chat job may link a chat file to an item (F3), after which the project's jobs read it, so a steered PM can widen it inside the project |
| F3 | A job links a file to make it readable elsewhere | E | One link rule in all three write batches: a job links only through `items/:key/attachments`, only as `pm`, only files it can already read, audited; an `attachments` member from a job on an item or a comment is 403. The owner cannot link another owner's unsent file | Low |
| F4 | Stored XSS: HTML, SVG, XML or a polyglot opened on the console's origin | E | Type by content from a closed list; SVG, HTML and XML are never in it. Only png, jpeg, webp, gif, mp4, webm and quicktime are `inline`; all else is `attachment` with `application/octet-stream`. Every answer carries `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin` and `Referrer-Policy: no-referrer`. The console shows files only in `<img>` and `<video>`, never a frame, never `innerHTML` | Low |
| F5 | Header injection or spoofing through the file name | T, S | The name is cleaned (`withoutInvisibles`, no control characters, no `/` or `\`, ≤ 200 characters), sent only as RFC 5987 `filename*` beside a fixed ASCII fallback, and shown by interpolation with `dir="auto"` | Low |
| F6 | Path traversal or overwrite on the runner | T | The path is `<ulid>.<ext>` with the extension from the server's type; the script creates the file exclusively, mode 0600, without following links, in a 0700 directory outside the clone | Low |
| F7 | **Prompt injection** in an image, a frame, a PDF, a log, a name or metadata | E | The constant prompt line names attached files as data. No name or content enters a prompt. Authorisation comes only from the identity that wrote the message (#1553: file text never authorises a chat action). Money, access, release and deletion keep the console's own confirmation | Medium, as for item text (C8) |
| F8 | **A private file reaches a public place**: committed, pasted into a public issue or quoted in a pull request | I | Files live outside the clone and go with the sandbox; the skill forbids committing or re-uploading them and quoting secrets from them; the console never copies a file to GitHub; the `ui-designer` skill names `docs/design/**` explicitly; GitHub Actions jobs get no files | Medium: a steered agent can still retype or copy what it sees |
| F9 | A secret in a screenshot or log | I | No text scan can see pixels, and the owner's text is not judged today. The owner can delete the file at once, and R2 keeps no versions. The rotate-first runbook gains this case | Medium |
| F10 | CSRF on the one non-JSON write | S | The part route alone may take `application/octet-stream`, matched by method and exact path; `Sec-Fetch-Site: same-origin` (or own `Origin`) is the binding check and stays. The match is a full-path expression (slug, ULID, part 1–40) because the middleware runs before routing. `text/plain`, forms and a missing type stay 415 | Low |
| F11 | Storage exhaustion, or a bill | D | Limits judged inside the INSERT over reserved bytes, purge backlog included; the part length is fixed by the declared size; complete compares the stored size and discards a mismatch; 120 new uploads and 1 GB of declared bytes per account per hour; unfinished uploads aborted after 24 h; environment caps add up to 9 GB | Low for money. One account can fill stage, three can fill production; acceptable while there is one customer, revisit before the second |
| F12 | Worker memory or CPU exhaustion | D | Bodies are streamed in both directions; the sniff reads 4 KiB; one range per request, a malformed or multiple one answered 416. A runner that does not send `X-Runner-Proxy: stream` (which a job cannot set) gets at most 8 MiB per file and 64 MiB per job, because its proxy buffers in the process that holds the keys; any job fetches at most 500 MB in 200 requests | Low |
| F13 | A decoder exploit (image, video, PDF) | E | The browser decodes in its own process sandbox, though in the console's own page. An image whose header claims more than 50 megapixels is served as a download. The Worker and the runner process never decode media. An agent's tools decode only as the unprivileged job user | Low |
| F14 | An archive bomb or an executable | D, E | Archives are never unpacked by the console, the runner or the script; no file gets an execute bit; there is no virus scan, and downloads are the opener's responsibility | Medium |
| F15 | Bytes changed after the check (swap between sniff and use) | T | The row turns `ready` by compare-and-set after the sniff; no route writes to a `ready` object, the multipart upload is closed, and the key is unique per id | Low |
| F16 | Location and device data in a photo reach members and agents | I | The browser removes it from JPEG before the upload | Low for JPEG once slice 2 ships (its metadata segments are cut out without re-encoding, only the orientation is kept). Medium for every other format, since agents receive files today and F8 could carry a location out |
| F17 | A deleted file stays readable | I | `deleted` is judged on every read; content is `Cache-Control: private, no-store` for downloads and `private, max-age=300` for previews; the service worker never stores `/api/**` (both asset groups exclude it, and content paths have no extension); the outbox retries the R2 delete and logs an error after 5 attempts | Low (up to 5 min in the reader's own browser) |
| F18 | Key frames that do not match the video | S | Frames come from the same owner who uploads the video, so they are trusted no more than it. The agent is told they are frames, with times | Low |
| F19 | Names, keys or content in logs and audit | I | Ids, sizes, enums only; a sentinel spec covers name, key and upload id | Low |
| F20 | **Free allowances used up**: upload-delete loops, repeated parts or `Range` reads spend R2 operations (billed) the Cloudflare account's 100,000 daily requests, or D1's 100,000 rows written a day (either stops the whole console) | D | Daily read and write counters per environment with half as one account's share, taken before R2 is touched, failing closed, and sized to a quarter of D1's daily rows (asserted by a spec); `2 × parts` part requests per upload; 120 uploads and 1 GB declared per hour; 200 content requests per job. Deleting is never budgeted, so a leaked secret can always be removed | Low for money. Medium for availability: a refused request still counts against the shared daily request limit, as on every route, and today's own D1 and request use is not measured yet |
| F21 | A member's granted runner (ADR 0013) copies the project's files to another tenant's machine | I | Files go only to runners of the project's own account; a grant reads none until the owner decides | Low |
| F22 | Files from a less trusted author, once members can write | E | T-3 does not enable member uploads; F13, F14, F16 and F18 assume the owner uploads and are re-rated first | None today |

## Checks before each slice ships

- S1: `rows_written` per route; one account at its half of a budget; deleting with the budget spent; a job forging
  `X-Runner-Proxy`; a granted, an Actions and an old runner; both budgets at their edge; a `pm` job that is not `chat`; links from every job
  role on all three routes; owner delete, expiry and account deletion each leaving no object; cross-account, cross-project, member, service and each job role on every route; the parallel quota race; a wrong part
  length; HTML, SVG and polyglot samples; range edges; CSRF on the part route; purge after an R2 failure; account deletion.
- S2 and S4: no blob or data URL needs a new CSP source; a hostile name renders as text; nothing previews outside the list.
- S3: a hostile name and a planted link do not change the path; the socket still refuses other projects; no file in the clone.
- S5: a CSP change, if frames need `media-src blob:`, is limited to `media-src`.
