import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChildren,
  DestroyRef,
  Directive,
  effect,
  ElementRef,
  ErrorHandler,
  forwardRef,
  inject,
  InjectionToken,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, IconButton, type ButtonSize } from '../button/button';
import { Icon, type IconName } from '../icon/icon';
import { LAZY_CHUNK_FAILURE } from '../lazy-chunk/lazy-chunk-failure';

/**
 * One action of a `tc-action-bar`: the element it sits on is the action itself (a `tc-button`, a link, or a component
 * whose first button or link is the action). `tcAction` is its name in the «Ещё» menu, already translated, so a
 * shortcut hint inside the button never reaches the menu. A `pinned` action never moves into the menu.
 * `tcActionAttention` is what the action has to say while it is folded (unread items, say), already translated: the
 * compact «Ещё» then shows a dot and adds it to its accessible name, so folding never hides that something waits.
 * `tcActionPending` says it is not known yet whether the action shows: a bar with a `row` waits for that (#1733).
 */
@Directive({ selector: '[tcAction]' })
export class ActionBarItem {
  readonly label = input.required<string>({ alias: 'tcAction' });
  readonly icon = input<IconName | null>(null, { alias: 'tcActionIcon' });
  readonly pinned = input(false, { alias: 'tcActionPinned', transform: booleanAttribute });
  readonly attention = input<string | null>(null, { alias: 'tcActionAttention' });
  readonly pending = input(false, { alias: 'tcActionPending', transform: booleanAttribute });
  readonly element: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    // An action rendered from another component's template (a screen's top-bar actions, #1423 S8) is not this bar's
    // content, so no content query sees it; it joins the bar through the injector its outlet was given instead.
    const bar = inject(ACTION_BAR, { optional: true });
    if (bar !== null) {
      inject(DestroyRef).onDestroy(bar.register(this));
    }
  }

  /**
   * The boxes the action takes in the row. A component host with `display: contents` (the new-task button) has no
   * box of its own, so its children stand in for it.
   */
  boxes(): readonly HTMLElement[] {
    if (getComputedStyle(this.element).display !== 'contents') {
      return [this.element];
    }
    return [...this.element.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
  }

  /** Its width in the row: from the left of its first box to the right of its last. */
  width(): number {
    const rects = this.boxes()
      .map((box) => box.getBoundingClientRect())
      .filter((rect) => rect.width > 0);
    if (rects.length <= 1) {
      return rects[0]?.width ?? 0;
    }
    return Math.max(...rects.map((rect) => rect.right)) - Math.min(...rects.map((rect) => rect.left));
  }

  /** The button or link a press on the action goes to: the element itself, or its first button or link. */
  pressTarget(): HTMLElement | null {
    return this.element.matches('button, a')
      ? this.element
      : this.element.querySelector<HTMLElement>('button, a');
  }
}

/** On a bar with a `row` while an action that arrived needs more room: a neighbour that can go gives it up. */
const SHORT_OF_ROOM = 'tc-action-bar--short';

/** How long a row waits for its actions: a read that never answers must not keep the others away. */
export const ROW_WAITS_MS = 2000;

interface Layout {
  /** In «Ещё». */
  readonly collapsed: readonly ActionBarItem[];
  /** Nowhere, until the next row. */
  readonly held: readonly ActionBarItem[];
}

interface ShownRow {
  readonly row: string;
  readonly width: number;
  readonly isOpen: boolean;
  readonly items: Set<ActionBarItem>;
  readonly folded: Set<ActionBarItem>;
}

/** The bar an action joins when it sits in a template rendered into the bar from elsewhere (see `ActionBar.register`). */
export const ACTION_BAR = new InjectionToken<Pick<ActionBar, 'register'>>('ActionBar');

/** Actions in the order they stand in the row, whichever way they joined it (a template outlet may sit between two). */
export function inDocumentOrder<T extends { readonly element: Node }>(items: readonly T[]): readonly T[] {
  return [...new Set(items)].sort((a, b) =>
    a.element === b.element
      ? 0
      : a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
  );
}

/**
 * Which actions move into «Ещё» (#1423 O8) so the rest fit `available` px on one row: unpinned ones in DOM order,
 * the first first, until the row plus the «Ещё» button fits. Empty when everything fits as it is. Pinned actions
 * stay, even when they alone do not fit (the row then wraps, which is the bar's last resort) — unless `foldsPinned`:
 * then, once every unpinned action is in «Ещё», the pinned ones follow from the last, so the first one stays longest.
 */
export function actionsToCollapse(
  widths: readonly number[],
  pinned: readonly boolean[],
  gap: number,
  moreWidth: number,
  available: number,
  foldsPinned = false,
): readonly number[] {
  const rowOf = (items: readonly number[]): number =>
    items.reduce((sum, width) => sum + width, 0) + gap * Math.max(items.length - 1, 0);
  // Half a pixel of slack: layout widths are fractional.
  if (rowOf(widths) <= available + 0.5) {
    return [];
  }
  // The unpinned ones first, from the left; then, where allowed, the pinned ones from the right.
  const indexes = widths.map((_, index) => index);
  const order = [
    ...indexes.filter((index) => !pinned[index]),
    ...(foldsPinned ? indexes.filter((index) => pinned[index]).reverse() : []),
  ];
  const collapsed: number[] = [];
  let used = rowOf(widths) + gap + moreWidth;
  for (const index of order) {
    if (used <= available + 0.5) {
      break;
    }
    collapsed.push(index);
    used -= (widths[index] ?? 0) + gap;
  }
  return collapsed.sort((a, b) => a - b);
}

/**
 * A page header's actions on one row (#1423 O8, B3): when they no longer fit beside the title, the first unpinned
 * ones move into an «Ещё» menu (the kit `Menu`: a popover on a Mac, a sheet on the phone) instead of wrapping onto a
 * second row. A picked item presses the hidden action itself, so its handler, dialog and focus return stay its own.
 * The bar takes the room its parent leaves it (`flex: 1 1 0`) and measures it; `collapse=false` turns the menu off
 * and lets the actions wrap (the phone's pattern). `compact` draws «Ещё» as an icon button (the phone's top bar).
 *
 * An action may also come from a template the bar renders through an outlet (`ngTemplateOutletInjector` set to
 * `bar.outletInjector`): it then joins by DI, and the row is measured in document order across both kinds.
 *
 * A bar whose actions come from answers takes a `row` (#1733): it shows them all at once, and from then on nothing in it
 * moves until the next `row`. What arrives later stands first if it comes first and fits, else joins «Ещё» if there is
 * one, else waits for the next `row`.
 *
 * ```html
 * <tc-action-bar>
 *   <a tc-button [tcAction]="t('analytics')" tcActionIcon="chart" routerLink="…">…</a>
 *   <button tc-button type="button" [tcAction]="t('find')" (click)="find()">…</button>
 *   <button tc-button variant="primary" type="button" [tcAction]="t('create')" tcActionPinned (click)="create()">…</button>
 * </tc-action-bar>
 * ```
 */
@Component({
  selector: 'tc-action-bar',
  imports: [Button, Icon, IconButton, TranslocoPipe],
  template: `
    <ng-content />
    @if (compact()) {
      <button
        #more
        tc-icon-button
        type="button"
        class="tc-action-bar__more"
        data-testid="action-bar-more"
        aria-haspopup="menu"
        [dot]="attention() !== null"
        [attr.aria-label]="
          attention() === null
            ? ('ui.moreActions' | transloco)
            : ('ui.moreActionsAttention' | transloco: { attention: attention() })
        "
        [attr.aria-expanded]="isOpen() ? 'true' : 'false'"
        (click)="openMore()"
      >
        <tc-icon name="more" size="lg" />
      </button>
    } @else {
      <button
        #more
        tc-button
        type="button"
        class="tc-action-bar__more"
        data-testid="action-bar-more"
        aria-haspopup="menu"
        [size]="size()"
        [attr.aria-expanded]="isOpen() ? 'true' : 'false'"
        (click)="openMore()"
      >
        <tc-icon name="more" size="sm" />
        {{ 'ui.more' | transloco }}
      </button>
    }
  `,
  providers: [{ provide: ACTION_BAR, useExisting: forwardRef(() => ActionBar) }],
  styleUrl: './action-bar.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-action-bar',
    '[class.tc-action-bar--one-row]': 'collapse() && foldPinned()',
    '[attr.data-collapsed]': 'collapsedCount()',
  },
})
export class ActionBar {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly hostInjector = inject(Injector);

  /** Moves actions into «Ещё» instead of wrapping; off, the actions wrap and «Ещё» never shows. */
  readonly collapse = input(true, { transform: booleanAttribute });
  /** The «Ещё» button's size: the region's one button size (V2), the same as the actions beside it. */
  readonly size = input<ButtonSize>('md');
  /** «Ещё» as an icon button, for a row of icon buttons (the phone's top bar, #1423 S8). */
  readonly compact = input(false, { transform: booleanAttribute });
  /**
   * Pinned actions fold too, last first, once the unpinned ones are all in «Ещё» and the row still does not fit: for a
   * bar whose neighbour must not be cut (the phone top bar's project name, #1423 S9a), rather than wrap.
   */
  readonly foldPinned = input(false, { transform: booleanAttribute });

  /** What the row belongs to (the screen's path): `null` while that is not known yet, `undefined` for an ordinary bar. */
  readonly row = input<string | null | undefined>(undefined);
  /** With a `row`: an answer that decides what stands in it is still under way. */
  readonly waits = input(false, { transform: booleanAttribute });

  /**
   * The `ngTemplateOutletInjector` for a template rendered inside the bar from another component's view: it holds
   * `ACTION_BAR` alone and no parent, so every other token the template's nodes ask for still comes from where the
   * template was declared (a store its page provides), never from the bar's side.
   */
  readonly outletInjector: Injector = Injector.create({
    providers: [{ provide: ACTION_BAR, useValue: this }],
  });

  private readonly content = contentChildren(ActionBarItem, { descendants: true });
  private readonly registered = signal<readonly ActionBarItem[]>([]);
  private readonly items = computed(() => [...this.content(), ...this.registered()]);
  private readonly more = viewChild.required('more', { read: ElementRef<HTMLElement> });
  /** The actions shown only in «Ещё» now, in DOM order. */
  private readonly collapsed = signal<readonly ActionBarItem[]>([]);
  protected readonly collapsedCount = signal(0);
  /** What the folded actions have to say (`tcActionAttention`), joined; `null` while none says anything. */
  protected readonly attention = computed(() => {
    // `null` and an empty string both say nothing.
    const said = this.collapsed().flatMap((item) => item.attention() || []);
    return said.length === 0 ? null : said.join(', ');
  });
  protected readonly isOpen = signal(false);
  private readonly isWaiting = computed(() => this.waits() || this.items().some((item) => item.pending()));
  private readonly isOverdue = signal(false);
  private shown: ShownRow | null = null;
  private closing: ReturnType<typeof setTimeout> | undefined;
  private sizes: ResizeObserver | null = null;
  /** The frame a measure the observer asked for waits on (0: none; cancelling it is a no-op). */
  private measureFrame = 0;
  /** Measuring waits for the first render: before it the row has no layout and «Ещё» is not in the view yet. */
  private isRendered = false;

  constructor() {
    afterNextRender(() => {
      this.isRendered = true;
      if (typeof ResizeObserver !== 'undefined') {
        // Not inside the callback: showing and hiding actions there resizes what it watches, which the browser reports
        // as a ResizeObserver loop (#1423 S9b). One measure on the next frame, however many sizes changed.
        this.sizes = new ResizeObserver(() => {
          cancelAnimationFrame(this.measureFrame);
          this.measureFrame = requestAnimationFrame(() => this.measure());
        });
        this.watch();
      }
      this.measure();
    });
    // New or removed actions: watch them and measure again. A relabelled one (a loading spinner, another language)
    // changes its own size, which the observer sees.
    effect((onCleanup) => {
      const row = this.row();
      this.isOverdue.set(false);
      if (typeof row === 'string') {
        const overdue = setTimeout(() => this.isOverdue.set(true), ROW_WAITS_MS);
        onCleanup(() => clearTimeout(overdue));
      }
    });
    effect(() => {
      this.items();
      this.collapse();
      this.foldPinned();
      this.row();
      this.isWaiting();
      this.isOverdue();
      untracked(() => {
        if (this.isRendered) {
          this.watch();
          this.measure();
        }
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.sizes?.disconnect();
      cancelAnimationFrame(this.measureFrame);
      clearTimeout(this.closing);
    });
  }

  /** Adds an action rendered here from another view; the returned function takes it out again. */
  register(item: ActionBarItem): () => void {
    this.registered.update((items) => [...items, item]);
    return () => this.registered.update((items) => items.filter((other) => other !== item));
  }

  /** Lays the row out again: every action shown to read its own width, then the ones that do not fit hidden. */
  measure(): void {
    const items = inDocumentOrder(this.items());
    const more = this.more().nativeElement;
    items.forEach((item) => item.element.style.removeProperty('display'));
    more.style.removeProperty('display');
    this.host.classList.remove(SHORT_OF_ROOM);
    const layout = this.isHeldBack() ? { collapsed: [], held: items } : this.layoutOf(items);
    [...layout.collapsed, ...layout.held].forEach((item) =>
      item.element.style.setProperty('display', 'none'),
    );
    if (layout.collapsed.length === 0) {
      more.style.setProperty('display', 'none');
    }
    this.collapsed.set(layout.collapsed);
    this.collapsedCount.set(layout.collapsed.length);
  }

  /** Nothing shows until the screen is known and what the row waits for has answered; a row once shown stays. */
  private isHeldBack(): boolean {
    const row = this.row();
    if (row === undefined || (this.shown !== null && !this.shown.isOpen && this.shown.row === row)) {
      return false;
    }
    if (row === null || (this.isWaiting() && !this.isOverdue())) {
      this.shown = null;
      return true;
    }
    return false;
  }

  private layoutOf(items: readonly ActionBarItem[]): Layout {
    if (!this.collapse()) {
      return { collapsed: [], held: [] };
    }
    // An action that renders nothing yet has no width: it takes no room and is no row of «Ещё».
    const present = items.filter((item) => item.width() > 0);
    const width = this.host.clientWidth;
    const row = this.row();
    if (row === undefined || row === null) {
      return { collapsed: this.toFold(present), held: [] };
    }
    const { shown } = this;
    if (shown === null || shown.row !== row || shown.isOpen) {
      const collapsed = this.toFold(present);
      this.show({ row, width, isOpen: true, items: new Set(present), folded: new Set(collapsed) });
      return { collapsed, held: [] };
    }
    const known = present.filter((item) => shown.items.has(item));
    const hasFolded = known.some((item) => shown.folded.has(item));
    const standing = known.filter((item) => !shown.folded.has(item));
    if (shown.width !== width || !this.hasRoomFor(standing, hasFolded)) {
      // Another width, or longer words: what stands there is laid out again, and a late action is late all the same.
      this.host.classList.remove(SHORT_OF_ROOM);
      this.shown = { ...shown, width, items: new Set(known), folded: new Set(this.toFold(known)) };
    }
    return this.withLate(present, this.shown ?? shown);
  }

  private show(shown: ShownRow): void {
    if (this.shown?.row !== shown.row) {
      // A screen's own actions join the row in the turn that shows it, some after the first measure; then it stands.
      clearTimeout(this.closing);
      this.closing = setTimeout(() => {
        if (this.shown !== null) {
          this.shown = { ...this.shown, isOpen: false };
        }
      });
    }
    this.shown = shown;
  }

  /** The row that stands, with what has arrived since. */
  private withLate(present: readonly ActionBarItem[], shown: ShownRow): Layout {
    const collapsed = present.filter((item) => shown.folded.has(item));
    let standing = present.filter((item) => shown.items.has(item) && !shown.folded.has(item));
    const held: ActionBarItem[] = [];
    // From the right, where the row ends: each may only stand before what is there already.
    for (const item of present.filter((other) => !shown.items.has(other)).reverse()) {
      if (collapsed.length > 0) {
        shown.folded.add(item);
        collapsed.push(item);
      } else if (
        inDocumentOrder([item, ...standing])[0] === item &&
        this.hasRoomFor([item, ...standing], false)
      ) {
        standing = [item, ...standing];
      } else {
        held.push(item);
        continue;
      }
      shown.items.add(item);
    }
    return { collapsed: inDocumentOrder(collapsed), held };
  }

  /** Whether the actions fit one row, if need be with the room a neighbour gives up for `SHORT_OF_ROOM`. */
  private hasRoomFor(items: readonly ActionBarItem[], hasMore: boolean): boolean {
    const boxes = [
      ...items.map((item) => item.width()),
      ...(hasMore ? [this.more().nativeElement.getBoundingClientRect().width] : []),
    ];
    const needed = boxes.reduce((sum, width) => sum + width, 0) + this.gap() * Math.max(boxes.length - 1, 0);
    if (needed <= this.host.clientWidth + 0.5) {
      return true;
    }
    this.host.classList.add(SHORT_OF_ROOM);
    if (needed <= this.host.clientWidth + 0.5) {
      return true;
    }
    this.host.classList.remove(SHORT_OF_ROOM);
    return false;
  }

  private toFold(items: readonly ActionBarItem[]): readonly ActionBarItem[] {
    return actionsToCollapse(
      items.map((item) => item.width()),
      items.map((item) => item.pinned()),
      this.gap(),
      this.more().nativeElement.getBoundingClientRect().width,
      this.host.clientWidth,
      this.foldPinned(),
    ).flatMap((index) => items[index] ?? []);
  }

  private gap(): number {
    return parseFloat(getComputedStyle(this.host).columnGap) || 0;
  }

  /**
   * The menu loads on the first press, so its overlay and sheet stay out of the initial bundle (#123). A chunk that
   * cannot load (offline, a stale service-worker cache) is reported and handed to the app's recovery, since Chromium
   * would refuse every later import of it (#1519); «Ещё» stays pressable to try again (#1423 S9b).
   */
  protected async openMore(): Promise<void> {
    const collapsed = this.collapsed();
    if (this.isOpen() || collapsed.length === 0) {
      return;
    }
    this.isOpen.set(true);
    try {
      const { openFoldedActions } = await import('./action-bar-menu');
      await openFoldedActions(this.hostInjector, this.more().nativeElement, collapsed);
    } catch (error: unknown) {
      this.hostInjector.get(ErrorHandler).handleError(error);
      this.hostInjector.get(LAZY_CHUNK_FAILURE, null)?.lazyChunkFailed(error);
    } finally {
      this.isOpen.set(false);
    }
  }

  private watch(): void {
    const sizes = this.sizes;
    if (sizes === null) {
      return;
    }
    sizes.disconnect();
    sizes.observe(this.host);
    inDocumentOrder(this.items()).forEach((item) => item.boxes().forEach((box) => sizes.observe(box)));
  }
}
