import { FocusTrapFactory, type FocusTrap } from '@angular/cdk/a11y';
import { DOCUMENT } from '@angular/common';
import { afterNextRender, DestroyRef, Directive, ElementRef, inject } from '@angular/core';

// The CDK's sheets and confirmations opened from inside the layer live in the overlay container, and the focus trap's
// anchors sit beside the layer: both must stay reachable.
const STAYS_REACHABLE = ['cdk-overlay-container', 'cdk-focus-trap-anchor'];
const NEVER_INERT = new Set(['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE']);

/**
 * Makes everything outside `layer` inert, from `layer` up to `<body>`: each sibling of the layer and of every
 * ancestor, except the CDK overlay container and focus-trap anchors. Siblings that were already inert are left as they are, so nested
 * layers and the CDK's own modal handling compose. Returns the undo.
 */
export function inertOutside(layer: HTMLElement): () => void {
  const body = layer.ownerDocument.body;
  const changed: HTMLElement[] = [];
  for (
    let node: HTMLElement = layer;
    node !== body && node.parentElement !== null;
    node = node.parentElement
  ) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (
        sibling === node ||
        !(sibling instanceof HTMLElement) ||
        sibling.hasAttribute('inert') ||
        NEVER_INERT.has(sibling.tagName) ||
        STAYS_REACHABLE.some((name) => sibling.classList.contains(name))
      ) {
        continue;
      }
      sibling.setAttribute('inert', '');
      changed.push(sibling);
    }
  }
  return () => {
    for (const element of changed) element.removeAttribute('inert');
  };
}

/**
 * A full-screen layer drawn in place over the app shell (#1315: Правка) that is a modal without the sheet's frame:
 * `role="dialog"` with `aria-modal`, Tab wraps inside it, and the shell outside is `inert` — out of the Tab order and
 * the accessibility tree — while it is open. Focus moves inside on open (`cdkFocusInitial`, else the first tabbable control) and, when the
 * layer goes and focus fell to `<body>` with it, back to the control that opened it.
 *
 * For a surface that fits a sheet or a centred dialog, use `Sheet`: it does all of this on top of the CDK dialog. The
 * host names itself with `aria-labelledby` or `aria-label`; Escape stays the host's own (e.g. a guard for unsaved
 * changes).
 */
@Directive({
  selector: '[tcModalLayer]',
  host: { role: 'dialog', 'aria-modal': 'true' },
})
export class ModalLayer {
  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const focusTrapFactory = inject(FocusTrapFactory);
    const document = inject(DOCUMENT);
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let trap: FocusTrap | null = null;
    let restoreShell: (() => void) | null = null;

    afterNextRender(() => {
      trap = focusTrapFactory.create(host);
      // Focus moves in before the shell goes inert: the opener is out there and would hold a focus nobody can see.
      if (!host.contains(document.activeElement)) trap.focusInitialElement();
      restoreShell = inertOutside(host);
    });

    inject(DestroyRef).onDestroy(() => {
      trap?.destroy();
      restoreShell?.();
      // Angular removes the host after destroy hooks: wait for that, then restore only focus that was lost with it.
      queueMicrotask(() => {
        const active = document.activeElement;
        const isLost = active === null || active === document.body || host.contains(active);
        if (isLost && opener?.isConnected === true) opener.focus();
      });
    });
  }
}
