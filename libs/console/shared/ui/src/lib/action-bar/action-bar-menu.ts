import { DestroyRef, type Injector } from '@angular/core';
import type { IconName } from '../icon/icon';
import { TranslocoService } from '@console/shared/i18n';
import { Menu, type MenuItem } from '../menu/menu';

/** What «Ещё» needs of a folded action: its menu name and icon, and the button or link a press goes to. */
export interface FoldedAction {
  label(): string;
  icon(): IconName | null;
  pressTarget(): HTMLElement | null;
}

/**
 * Why the action cannot be pressed now, as its button says it: `disabled`, `aria-disabled` (with the visible reason it
 * points at through `aria-describedby`, else `unavailable`), or `aria-busy` (`busy`). `null` while it can be.
 */
export function blockedOf(
  target: HTMLElement | null,
): { readonly kind: 'unavailable' | 'busy'; readonly reason: string | null } | null {
  // Gone since the bar was read (#1733): a press would go nowhere.
  if (target?.isConnected !== true) {
    return { kind: 'unavailable', reason: null };
  }
  if (target.getAttribute('aria-busy') === 'true') {
    return { kind: 'busy', reason: null };
  }
  const isDisabled =
    (target instanceof HTMLButtonElement && target.disabled) ||
    target.getAttribute('aria-disabled') === 'true';
  if (!isDisabled) {
    return null;
  }
  const reason = (target.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .flatMap((id) => {
      const text = id === '' ? '' : (target.ownerDocument.getElementById(id)?.textContent ?? '');
      return text.trim() === '' ? [] : [text.replace(/\s+/g, ' ').trim()];
    })
    .join(' ');
  return { kind: 'unavailable', reason: reason === '' ? null : reason };
}

/**
 * «Ещё»'s menu of the folded actions (#1423 O8), loaded on the first press: the shell's top bar is a bar too, and the
 * menu's overlay and sheet would otherwise land in the app's initial bundle (#123). A picked action is pressed itself;
 * one that is off or busy stays off in the menu, saying why, instead of doing nothing.
 */
export async function openFoldedActions(
  injector: Injector,
  opener: HTMLElement,
  actions: readonly FoldedAction[],
): Promise<void> {
  // Read here, in the menu's own chunk, so the bar in the shell's first download carries no translate callback.
  const transloco = injector.get(TranslocoService);
  const translate = (key: string): string => transloco.translate<string>(key);
  const offOf = (action: FoldedAction): string | undefined => {
    const blocked = blockedOf(action.pressTarget());
    return blocked === null
      ? undefined
      : (blocked.reason ?? translate(blocked.kind === 'busy' ? 'ui.actionBusy' : 'ui.actionUnavailable'));
  };
  const items = actions.map((action, index): MenuItem => {
    const icon = action.icon();
    const off = offOf(action);
    return {
      id: String(index),
      label: action.label(),
      ...(icon === null ? {} : { icon }),
      ...(off === undefined ? { offNow: () => offOf(action) } : { off }),
    };
  });
  const picked = await injector
    .get(Menu)
    .open(opener, { label: translate('ui.moreActions'), groups: [{ items }] }, injector.get(DestroyRef));
  const action = picked === null ? undefined : actions[Number(picked)];
  const target = action?.pressTarget() ?? null;
  if (target !== null && blockedOf(target) === null) {
    target.click();
  }
}
