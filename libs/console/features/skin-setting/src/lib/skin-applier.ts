import { DOCUMENT } from '@angular/common';
import { effect, inject, Injectable } from '@angular/core';
import { DEFAULT_SKIN, PersistedStateStore, Skin } from '@console/shared/persisted-state';

export const SKIN_ATTRIBUTE = 'data-skin';

/** `classic` is the absence of the attribute, so the token sheet needs no rule for the default look. */
export function applySkin(root: HTMLElement, skin: Skin): void {
  if (skin === DEFAULT_SKIN) {
    root.removeAttribute(SKIN_ATTRIBUTE);
  } else {
    root.setAttribute(SKIN_ATTRIBUTE, skin);
  }
}

/**
 * Keeps `<html data-skin>` in step with the device's choice (#1179). The first paint is covered by `skin-init.js`;
 * this follows later changes. On `<html>`, not on a wrapper: sheets and dialogs are portalled under `<body>`.
 */
@Injectable({ providedIn: 'root' })
export class SkinApplier {
  private readonly root = inject(DOCUMENT).documentElement;
  private readonly store = inject(PersistedStateStore);

  constructor() {
    effect(() => applySkin(this.root, this.store.skin()));
  }
}
