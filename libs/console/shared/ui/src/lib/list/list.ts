import { NgTemplateOutlet } from '@angular/common';
import { booleanAttribute, ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink, type UrlTree } from '@angular/router';

export type ListRowAlign = 'center' | 'start';

/**
 * A vertical list of rows on one paper surface. Give it an accessible name
 * (`aria-label` or `aria-labelledby`) when the screen has more than one list.
 *
 * With `grid` (#766) the same rows become a grid of cards once the nearest size container is at least
 * `--cq-grid-min` wide, and stay rows below it: CSS alone switches, so focus and the DOM never change. The rows'
 * leading slot becomes the card's top, their `tc-row-kicker` shows above the title, the trailing slot is hidden from
 * view (still read), and a `tc-list-heading` starts a new grid row. Without a size container around it the list stays rows.
 */
@Component({
  selector: 'tc-list',
  template: '<ng-content />',
  styleUrl: './list.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-list',
    role: 'list',
    '[class.tc-list--plain]': 'plain()',
    '[class.tc-list--grid]': 'grid()',
  },
})
export class List {
  /** No surface or border: rows sit directly on the page, as in the sidebar. */
  readonly plain = input(false, { transform: booleanAttribute });
  /** Rows that turn into a grid of cards in a container of at least `--cq-grid-min` (#766). */
  readonly grid = input(false, { transform: booleanAttribute });
}

/**
 * A label between the cards of a `grid` list (#766), e.g. one per type. Hidden while the list shows rows, so a row
 * list looks as it did. It is for the eye only (`aria-hidden`): a list may hold list items alone (axe
 * `aria-required-children`), and a list item for it would add to the count a screen reader gives. Say what it says
 * in each row too (a visually hidden trailing chip is still read).
 *
 * ```html
 * <tc-list-heading>Decisions <span>3</span></tc-list-heading>
 * ```
 */
@Component({
  selector: 'tc-list-heading',
  template: '<ng-content />',
  styleUrl: './list-heading.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-list-heading tc-kicker', 'aria-hidden': 'true' },
})
export class ListHeading {}

/**
 * One row: leading slot, title, subtitle, an unclamped detail line, trailing slot and trailing text. With `link`
 * (router commands) or `href` the whole row is a link, with `button` it is a button; otherwise it is static. The
 * interactive element is inside the list item so the list keeps its semantics and the row keeps the browser's.
 *
 * A control in the `tc-row-action` slot (pin, archive…) renders **beside** the surface, not
 * inside it, so an interactive row never nests another control; give it its own `aria-label`. With `overlayAction` an
 * icon-sized one sits over the row's end instead, still a sibling, so the row keeps its full width (#1145).
 *
 * With `align="start"` the row's parts sit on the title's first line instead of the middle of a wrapped title.
 *
 * `tc-row-kicker` is a short line above the title (a type with its icon) shown only on the cards of a `grid` list.
 *
 * `tc-row-trailing-text` is a word at the end of the row instead of a control ("Project ›", "Archived", #194):
 * accent ink, or secondary ink on a `muted` row — still AA, never greyed below 4.5:1.
 *
 * ```html
 * <tc-list-row button [current]="isActive" (click)="open()">
 *   <tc-icon tc-row-leading name="inbox" />
 *   <span tc-row-title>Needs you</span>
 *   <span tc-row-subtitle>3 questions</span>
 *   <tc-chip tc-row-trailing tone="accent">3</tc-chip>
 * </tc-list-row>
 * ```
 */
@Component({
  selector: 'tc-list-row',
  imports: [NgTemplateOutlet, RouterLink],
  templateUrl: './list-row.html',
  styleUrls: ['./list-row.css', './list-row-grid.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-list-row',
    role: 'listitem',
    '[class.tc-list-row--interactive]': 'isInteractive()',
    '[class.tc-list-row--current]': 'current()',
    '[class.tc-list-row--muted]': 'muted()',
    '[class.tc-list-row--inset]': 'inset()',
    '[class.tc-list-row--overlay-action]': 'overlayAction()',
    '[class.tc-list-row--start]': "align() === 'start'",
  },
})
export class ListRow {
  /**
   * Router commands for an in-app link row: navigates without a reload, unlike `href`. A `UrlTree` (from
   * `Router.parseUrl`) keeps a stored URL's query and fragment, which a command string would encode into the path.
   */
  readonly link = input<string | readonly unknown[] | UrlTree | null>(null);
  readonly href = input<string>('');
  readonly button = input(false, { transform: booleanAttribute });
  /**
   * Marks the row the user is on, e.g. the open project: `aria-current="page"` on a link row (it leads to the page
   * shown, #1517), `"true"` on a button or static row.
   */
  readonly current = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  /**
   * With `href`: the link opens in a new tab without an opener (GitHub pages). Say so in the row's text for
   * screen readers; the kit does not add copy of its own.
   */
  readonly external = input(false, { transform: booleanAttribute });
  /** Secondary ink for a row the user cannot act on (an archived project); its text stays AA. */
  readonly muted = input(false, { transform: booleanAttribute });
  /** Keeps the leading slot's width when it is empty, so the text lines up with rows that have an icon (#1145). */
  readonly inset = input(false, { transform: booleanAttribute });
  /** An icon-sized `tc-row-action` over the row's end, so the row keeps its full width (#1145); a wide one stays beside. */
  readonly overlayAction = input(false, { transform: booleanAttribute });
  /**
   * `start` puts the leading slot, the trailing slots and a beside-the-row action on the title's first line, for a
   * title that can wrap onto more lines (#1145); `center` centres them against the whole text block.
   */
  readonly align = input<ListRowAlign>('center');
  /** Already translated: the accessible name of a link or button row when its visible text says less. */
  readonly label = input('');

  protected isInteractive(): boolean {
    return this.button() || this.href() !== '' || this.link() !== null;
  }
}
