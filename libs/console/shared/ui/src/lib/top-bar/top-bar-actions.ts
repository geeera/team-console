import { Injectable, signal, TemplateRef } from '@angular/core';

// Apart from the `TopBarAction` directive (#1524): the shell reads this on its first screen, and a bundler chunk
// holds whole modules, so the directive only lazy pages use would ride along into the initial bundle.

/**
 * The screen's own action in the app's top bar on the phone (#114: Commands in a project space). The top bar belongs
 * to the shell and the screen below it to a page, which may not import each other; this holds the one template the
 * current screen offers, and the shell renders it next to its own trailing actions.
 */
@Injectable({ providedIn: 'root' })
export class TopBarActions {
  readonly template = signal<TemplateRef<unknown> | null>(null);
}
