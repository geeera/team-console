import { DestroyRef, inject, Injectable, Injector } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { openAnchoredPopover, panelPresentationOf } from '../popover/anchored-popover';
import { Sheet } from '../sheet/sheet';
import { MenuPanel, type MenuPanelData, type MenuSpec } from './menu-panel';

export type { MenuGroup, MenuItem, MenuSpec } from './menu-panel';

/**
 * A menu of choices (#409): a popover next to the button that opened it on a Mac, a bottom action sheet on the
 * phone. `open` resolves with the picked item's id, or `null` when it closed without a pick (Escape, Tab, a click
 * outside, the sheet's close). Focus goes back to the opener either way; the caller then moves it where the result
 * needs it. The opener sets `aria-expanded` from the pending promise.
 *
 * `lifetime` is the opener's `DestroyRef`: once the opener is destroyed (a fast navigation) the popover is disposed, or
 * the sheet closed, and `open` resolves `null`, as Select and DatePicker do with theirs; an opener already destroyed
 * opens nothing. Without one the menu lives
 * until it closes by itself.
 */
@Injectable({ providedIn: 'root' })
export class Menu {
  private readonly sheet = inject(Sheet);
  private readonly injector = inject(Injector);

  open(opener: HTMLElement, spec: MenuSpec, lifetime?: DestroyRef): Promise<string | null> {
    // An opener destroyed before it opened (while «Ещё»'s chunk loaded): nothing to open, and no hook to register.
    if (lifetime?.destroyed) {
      return Promise.resolve(null);
    }
    return panelPresentationOf(this.injector) === 'sheet'
      ? this.openSheet(opener, spec, lifetime)
      : this.openPopover(opener, spec, lifetime);
  }

  private async openSheet(
    opener: HTMLElement,
    spec: MenuSpec,
    lifetime?: DestroyRef,
  ): Promise<string | null> {
    const ref = this.sheet.open<string | null, MenuPanelData>(MenuPanel, {
      title: spec.title ?? spec.label,
      data: { spec, presentation: 'sheet', close: (id) => ref.close(id) },
      // The sheet's own first focus would win over the panel's: point it at the checked or first enabled item.
      autoFocus: spec.radio
        ? '.tc-menu__item[aria-checked="true"]'
        : '.tc-menu__item:not([aria-disabled="true"])',
    });
    const stopWatching = lifetime?.onDestroy(() => ref.close(null));
    const picked = await firstValueFrom(ref.closed, { defaultValue: null });
    stopWatching?.();
    opener.focus();
    return typeof picked === 'string' ? picked : null;
  }

  private openPopover(opener: HTMLElement, spec: MenuSpec, lifetime?: DestroyRef): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      let isDone = false;
      const close = (id: string | null): void => {
        if (isDone) {
          return;
        }
        isDone = true;
        stopWatching?.();
        popover.dispose();
        opener.focus();
        resolve(id);
      };
      const popover = openAnchoredPopover<MenuPanel, MenuPanelData>(this.injector, MenuPanel, {
        origin: opener,
        align: 'end',
        panelClass: 'tc-menu-pane',
        data: { spec, presentation: 'popover', close },
        onOutside: () => close(null),
        onDetach: () => close(null),
      });
      const stopWatching = lifetime?.onDestroy(() => close(null));
    });
  }
}
