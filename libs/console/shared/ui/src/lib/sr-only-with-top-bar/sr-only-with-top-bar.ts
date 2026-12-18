import { Directive } from '@angular/core';
import { isTabletSignal } from '../is-phone/is-phone';

/**
 * A page title kept for assistive tech only where the shell's top bar already shows the same words: under the
 * sidebar's width (`BREAKPOINTS.tablet`), the phone and the tablet alike (#1518, UX audit P3-3: on a tablet the `h1`
 * repeated the top bar 40 px below it and took ~90 px). Same contract as `SrOnlyOnPhone`, which stays for what only
 * the phone hides (an icon button's words): the global `.tc-sr-only`, so the title stays in the accessibility tree
 * and takes route-arrival focus, and it is never shown on focus (#1031).
 *
 * ```html
 * <h1 tcSrOnlyWithTopBar class="tc-page__title" tabindex="-1">Needs you</h1>
 * ```
 */
@Directive({
  selector: '[tcSrOnlyWithTopBar]',
  host: {
    '[class.tc-sr-only]': 'hasTopBar()',
  },
})
export class SrOnlyWithTopBar {
  protected readonly hasTopBar = isTabletSignal();
}
