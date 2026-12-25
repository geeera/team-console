# #1556 PR page: visual pass

Static mock of the agreed UX (`docs/design/ux/1556-pr-page.md`) in «Пульт» (ADR 0012), real tokens only
(`tokens.css` is a snapshot of the library file; `kit.css` mirrors the kit's own rules). Open
`index.html?state=<id>&theme=light|dark&device=mac|phone`, with `&shot=1` to hide the toolbar. The PR data is invented.
Screenshots: Mac 1280 and phone 390, reduced motion.

## Decisions

1. **Readiness card tone.** The words decide and the tone repeats them through the kit `Callout` rule and the `Chip`
   in the card head. `success` (`--success-text`/`--success-soft`): ready, merged, and readiness under merge-off,
   no-permission and member. `warning` (`--warning-*`): waits on someone, meaning not ready, conflict, stale head or
   base, and the owner's hold. `danger` (`--danger-*`): broke on its own, meaning could not check and failed. Neutral
   (`--border-strong`, `--bg-sunken` chip): facts with no judgement, meaning CI running, draft, fork, wrong base,
   in flight, unknown, already merged and closed. CI running, in flight and unknown add `LiveDot` before the status.
   The card's own edge takes a tone only where the owner acts: `--success-text` while «Слить в dev» is live and once
   merged, `--danger-text` on failed. The status line is the `Callout` title (`--type-card-title`), the card is a
   `--r-surface` panel with `--shadow-1`, and «Готовность к слиянию» is a `tc-kicker` h2.
2. **The button when it is not available:** `Button off` (dashed `--border-strong`, `--text-2`, full opacity, so it
   passes AA). `aria-disabled` points at the reasons and the hint. Reasons use `--warning-text` dots of `--dot-size`.
3. **Merged:** the house seal is used. `Seal tone="ink"` with the label «Слито» takes the chip's place in the card head,
   so the word is not stamped twice. Its press is `--dur-base`/`--ease-emph` and collapses under reduced motion; the
   glow is `--ink-glow` (night only).
4. **Before/after on the Mac:** a pair of two equal `minmax(0,1fr)` columns with a `--space-3` gap. Each frame is
   `--thumb-ratio` and cropped from the top, as artifact cards are (#766), with a `--border-strong` edge and
   `--r-md`. The caption «До»/«После» sits under the picture in `--type-kicker` and never covers it. Clicking opens
   `Sheet size:'full'`. Outdated pairs fade only the frames (`--disabled-opacity`), so their words keep full contrast.
5. **Phone:** one picture per pair under the kit `Segmented` on `.tc-track`, with «После» chosen first. Every control
   is 44 px through the touch density tokens.
6. **Pinned column:** `--pane-w` (392 px) from `--cq-split-min` (960 px container), held by `PinnedColumn`. The spec's
   360 has no token.
7. **Stale and offline banners** (`Banner tone="warning"`) sit inside the pinned column directly above the card
   (`--space-2`). The warning and the card's «Обновить», the only one on a stale page, stay in view while the owner scrolls the old pictures. On the phone
   they keep the same DOM order: banner, then card.
8. **Confirm:** `ConfirmDialog` as a `--dialog-max-w` dialog on the Mac and a bottom sheet (`--r-sheet`) on the
   phone. The sheet is portalled above the top and tab bars. Its note uses `--border-w-strong` and `--text-3`.
9. **Before/after placeholders** are drawn in the screen's own theme (`--pult-day-*` and `--night-*`), whatever the
   page theme is.
10. **AA:** every visible text pair measures at least 5.7:1 in both themes across 11 states (checked by script). The
    edges of controls are `--border-strong`, which is at least 3:1 by the ADR 0012 contract.
