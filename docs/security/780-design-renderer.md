# #780 S3 threat model: the design renderer frame

Date: 2026-12-03. Scope: the sandboxed renderer of #780 «Живые блоки» (UX addendum §0 Q2 and §2; owner approval
2026-12-03). It covers the renderer page, the frame that hosts it, the message protocol between them, and the
headers. The canvas (S5), revisions (S6) and the plugin's `tc-design shoot` (S7) build on this model and must keep
its controls. Severity and STRIDE letters are the ones used in [309-threat-model.md](309-threat-model.md).

## What it is

- `apps/design-renderer` is an Angular entry with the kit. Its tag `boundary:sandboxed-renderer` lets it import shared
  code alone (`eslint.config.mjs` `sandboxConstraints`, proven by `module-boundaries.spec.ts`), so no entity, feature,
  widget or page — and none of their stores or API clients — can reach the frame. It has the kit (`@console/shared/ui`), `@shared/contracts` and the kit's
  own copy. It has no router, no API client, no store, no storage and no service worker. Its `HttpClient` backend
  refuses every request (`provideRefusingHttp`).
- The renderer draws one frame of a `tc-design/v1` document (#780 S1: `checkDesignDoc`, `DESIGN_COMPONENTS`). Every
  registry component maps to its kit component through a static switch (`design-node.html`); slots project into the
  kit's named places. There is no dynamic component, no `innerHTML` and no URL binding, and text is rendered by
  interpolation only. Every style value comes from a fixed token map, never from the document.
- `scripts/inline-page.mjs` makes it one self-contained document: one ES module re-bundled with esbuild, the
  stylesheet inline and the fonts as `data:` URIs. The build fails if any import, `url()` other than `data:`,
  `@import`, closing tag or file reference is left. The output is `page.json` `{html, scriptHash}`, copied into the
  console build at `/design-renderer/page.json`.
- The api Worker answers `GET /design-renderer/` (`routes/design-renderer.ts`, `run_worker_first`) with that page
  and the CSP below. Every other path under `/design-renderer/`, `page.json` included, is a 404.
- The console frames it through `DesignRendererFrame` (`@console/entities/design`). Its attributes are static:
  - `src` is the constant `/design-renderer/`, never an input;
  - `sandbox="allow-scripts"`, `allow=""` and `referrerpolicy="no-referrer"`;
  - the iframe has exactly the frame's device size;
  - the frame's theme (`data-theme` on its own root element, #1167) and motion (`data-motion`) come from the
    console's message, never from the app's document;
  - `aria-hidden`, because the layers panel is the accessible model.

## Why one inline document

The frame's origin is opaque, so any request it makes carries no cookies. Cloudflare Access sits in front of every
deployed console (ADR 0001 decision 7) and would refuse a script, stylesheet or font fetched from the frame. That
failure would be silent on the local stack and in e2e, which run without Access. So the page makes no request after
its own navigation, which is same-site from the console and carries the Access cookie. The e2e proves this from the
browser's request log.

## Controls

| # | Threat | STRIDE | Control | Proof |
| - | ------ | ------ | ------- | ----- |
| 1 | A document field runs code in the console. | E | The console never renders the document. Only the renderer does, in a frame at an opaque origin. | `design-renderer-frame.spec.ts`, e2e «isolated» |
| 2 | A document field runs code in the renderer: markup in text, a URL, a style string. | T, E | Static type → kit switch, interpolation only, no `[innerHTML]`, `[href]` or `[src]`, a token map for styles. The renderer re-checks the whole document with S1's `checkDesignDoc` and refuses it whole on any unknown type, key, component, prop, token or slot, unsafe text (tags, script or non-https URLs, CSS), a duplicate id, depth > 32, > 4,000 nodes or > 512 KB. | `design-check.spec.ts` (S1), `renderer-root.spec.ts` «interpolation only», «refuses it whole», every golden document |
| 3 | Script in the renderer, through an Angular or kit bug, reaches the session or the API. | I, E | `sandbox="allow-scripts"` without `allow-same-origin` gives an opaque origin: no cookies, no storage, no service worker, no access to the parent's DOM. CSP `connect-src 'none'` (fetch, XHR, beacon, WebSocket) and `default-src 'none'`. The `HttpClient` backend refuses. | e2e «isolated»: `self.origin === 'null'`; `document.cookie`, `localStorage` and `parent.document` throw `SecurityError`; `fetch('/api/…')` is refused; the frame's request log holds only its document |
| 4 | The page opened by itself (a link, a new tab) runs with the console's origin and the session. | E | The page's own CSP carries `sandbox allow-scripts`, so it is opaque even top-level and has `connect-src 'none'`. With no parent it draws nothing (`RendererChannel.isFramed`). | e2e «opened by itself» |
| 5 | Another site frames the renderer and drives it. | S, T | CSP `frame-ancestors 'self'`. The renderer accepts a message only from `window.parent`, only on its own URL origin (`isFromConsole`), and posts only to that origin. | `design-renderer-protocol.spec.ts`, `renderer-root.spec.ts` |
| 6 | Another window or frame posts to the console as if it were the renderer: fake boxes, selections or text edits. | S, T | The console takes a message only when `event.source` is this iframe's window and `event.origin === 'null'` (`isFromRenderer`). The message must parse exactly: known kind, version 1, no extra key, ids of the document it sent (`designNodeIdsOf`), finite bounded numbers, ≤ 4,000 boxes, text ≤ 2,000 characters. The result is a fresh object. Answers to an older render are dropped by `seq`. Gestures count only in `edit` mode. | `design-renderer-protocol.spec.ts` (43 cases), `design-renderer-frame.spec.ts` |
| 7 | The console's messages reach the wrong window. | I | Posted to `iframe.contentWindow` only. The target origin must be `*`, because an opaque origin has no name. What goes out is the design document (repository content the owner already sees), the frame id, theme, language and mode, and never a token, cookie, account or app data. A frame that navigated away (it cannot: no top navigation, and its own navigation would be its own code) would get only that. | code review, `DesignRendererFrame` |
| 8 | A script injected into the page itself. | T | CSP `script-src '<sha256 of the one inline module>'`, with no `'unsafe-inline'` and no `'unsafe-eval'`. The hash is computed at build time from the exact script text. `base-uri 'none'`, `form-action 'none'`, `object-src 'none'`. | `routes/design-renderer.spec.ts`, `inline-page.spec.ts` |
| 9 | The console's own CSP widened to frame anything of its origin. | E | No `'self'` in `frame-src`. A deployed console is itself on `*.workers.dev`, which the existing family already allows. The local sources are path-scoped (`http://localhost:*/design-renderer/`, `http://127.0.0.1:*/design-renderer/`). Code frames own-origin content only through `DesignRendererFrame`'s constant path, while `Frame` (`frameSrcOf`) still refuses the console's own origin. | `security-headers.spec.ts` |
| 10 | The renderer page served stale after a deploy, or the SPA shell served at its path. | D | `Cache-Control: no-cache` with an ETag (304 on revalidation). `run_worker_first` sends the path to the Worker. A missing or malformed `page.json` is a logged 404, never the shell. `ngsw-config.json` keeps `/design-renderer/**` out of the navigation fallback. | `routes/design-renderer.spec.ts`, `pwa.spec.ts`, `worker-config.spec.ts` |
| 11 | Resource exhaustion through a huge document. | D | The renderer refuses > 4,000 nodes or > 32 levels. The console caps boxes at 4,000. S1's `tc-design check` adds the 512 KB cap at the source. | `design-doc.spec.ts` |

## Residual risks

- **R1 (Low), `style-src 'unsafe-inline'` in the page.** Angular adds component styles at run time. With no network,
  injected CSS can only restyle the frame; it cannot exfiltrate (`img-src`/`font-src` are `data:` only).
- **R2 (Low), the `*` target origin of the console's posts.** The data is the design document, which is not secret
  from anyone who can open the console. It would matter only if a future message carried app data. Rule: never add
  one. The protocol's parsers make an extra key a refused message.
- **R3 (Low), a custom domain for the console.** The `frame-src` family covers `*.workers.dev` only. A custom domain
  needs its path-scoped `https://<domain>/design-renderer/` source in `_headers`. Without it the frame is blocked by
  CSP, which fails closed.
- **R4 (Low), the bundle carries the whole kit and Angular's router** (`ListRow` imports `RouterLink`): about 470 kB
  raw, ~120 kB over the wire, revalidated by ETag. No route is registered, so the router never navigates; a lighter
  `ListRow` is a kit follow-up, not a security one.

- **R5 (Low), a navigated frame.** Script inside the renderer could navigate its own frame to another sandboxed page
  on an allowed host, and the console would still take that page's messages, since it too has the opaque origin
  `null`. It gains nothing beyond what that script already had: the console sends only the design document and view
  settings, and accepts answers only about ids it sent. Rule: no message ever carries more.
- **R6 (Low), the local `frame-src` sources in production.** The two path-scoped localhost sources ship in every
  environment's `_headers`; they matter only to an attacker who can already inject markup into the console. A
  build-time split of `_headers` per environment is a follow-up.

## Rules for later slices

- S5 and S6 host the frame only through `DesignRendererFrame`. They never build an iframe to `/design-renderer/`
  themselves, and never add `allow-same-origin`.
- A new message kind goes into `design-renderer-protocol.ts`, with a parser case and specs on both sides. App data,
  tokens and identity never go into a message.
- S5 clips the boxes it draws to the frame: the protocol bounds coordinates (±100,000 px), not to the frame, because
  content may run past it, so a misbehaving renderer must not be able to draw over the console.
- S6 re-checks an edited document with `checkDesignDoc` before it is saved, and shows edited text as plain text only;
  `edit-text` carries up to 2,000 characters of anything.
- A new block in the renderer maps through the static switch to a presentational kit component, with mock data only:
  no store, no API, no `[innerHTML]`.
