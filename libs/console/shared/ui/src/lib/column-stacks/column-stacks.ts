import { afterEveryRender, DestroyRef, Directive, ElementRef, inject } from '@angular/core';

/** The implicit row unit the items span, in px: fine enough that an item's height is kept to the pixel. */
export const COLUMN_STACK_ROW_PX = 1;

/** How many row units an item of `height` px takes, the gap under it included. */
export function rowSpanOf(height: number, gap: number, unit: number = COLUMN_STACK_ROW_PX): number {
  return Math.max(1, Math.ceil((Math.max(height, 0) + Math.max(gap, 0)) / unit));
}

/** The number of column tracks a computed `grid-template-columns` holds («448px 448px» → 2). */
export function columnCountOf(template: string): number {
  const tracks = template.trim();
  return tracks === '' || tracks === 'none' ? 1 : tracks.split(/\s+/).length;
}

/**
 * Independent column stacks for a grid of cards of uneven height (#1549, UX audit P3-13): each column packs its own
 * items, so a short card no longer leaves a void beside a long one. Item `i` stays in column `i mod n` from the
 * first time the directive sees it (a later answer, expansion or removal elsewhere never moves it), so the DOM — and
 * with it the reading and Tab order — stays the list's order, which CSS `columns` would break and rebalance.
 *
 * On the host grid (it keeps its own `grid-template-columns` and column gap): with two or more tracks the directive
 * sets 1 px implicit rows, `dense` flow (each item takes the first free row of its own column) and no row gap, then
 * gives each child its column and a `grid-row-end` span of its height plus the gap, measured after every render
 * before the frame paints (so an arrival's scroll finds the final layout) and again whenever a child resizes or the
 * children change. With one track,
 * or without `ResizeObserver`, it leaves the grid exactly as it was.
 *
 * ```html
 * <ul class="cards" tcColumnStacks>…</ul>
 * ```
 */
@Directive({ selector: '[tcColumnStacks]' })
export class ColumnStacks {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly columns = new WeakMap<Element, number>();
  private columnCount = 0;
  private gap = 0;
  private sizes: ResizeObserver | null = null;
  private children: MutationObserver | null = null;
  private readonly watched = new Set<Element>();

  constructor() {
    afterEveryRender({
      earlyRead: () => this.read(),
      write: (isStacked) => {
        this.watch();
        this.apply(isStacked);
      },
    });
    inject(DestroyRef).onDestroy(() => {
      this.sizes?.disconnect();
      this.children?.disconnect();
    });
  }

  /** The grid's tracks and gap as laid out now; `true` when there are columns to stack. */
  private read(): boolean {
    if (typeof ResizeObserver === 'undefined') {
      return false;
    }
    const style = getComputedStyle(this.host);
    // The authored gap: once stacked the row gap is 0, so the column gap stands for both.
    this.gap = parseFloat(style.columnGap) || 0;
    const count = this.explicitColumnCount();
    if (count !== this.columnCount) {
      this.columnCount = count;
      this.forgetColumns();
    }
    return count > 1;
  }

  /**
   * The explicit tracks alone. The computed `grid-template-columns` lists implicit tracks too, and an item this
   * directive placed in column 3 while the grid was wider keeps an implicit third track after it narrows, so the
   * count would never drop (#1549 rework). The placements are lifted for the one read and put back before anything
   * paints; `apply` then sets them for the count read here.
   */
  private explicitColumnCount(): number {
    const placed = this.itemsOf().filter((item) => item.style.getPropertyValue('grid-column') !== '');
    if (placed.length === 0) {
      return columnCountOf(getComputedStyle(this.host).gridTemplateColumns);
    }
    const columns = placed.map((item) => item.style.getPropertyValue('grid-column'));
    for (const item of placed) {
      item.style.removeProperty('grid-column');
    }
    const count = columnCountOf(getComputedStyle(this.host).gridTemplateColumns);
    placed.forEach((item, index) => item.style.setProperty('grid-column', columns[index] ?? ''));
    return count;
  }

  private itemsOf(): HTMLElement[] {
    return [...this.host.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
  }

  private watch(): void {
    if (typeof ResizeObserver === 'undefined' || this.sizes !== null) {
      return;
    }
    // Only the items are observed: a new frame width reaches them as a new width, and the callback changes spans
    // alone — the host's height, never an item's size — so it cannot loop.
    this.sizes = new ResizeObserver(() => this.apply(this.read()));
    this.children = new MutationObserver(() => this.apply(this.read()));
    this.children.observe(this.host, { childList: true });
  }

  private apply(isStacked: boolean): void {
    const items = this.itemsOf();
    this.observe(items);
    if (!isStacked) {
      this.reset(items);
      return;
    }
    const style = this.host.style;
    style.setProperty('grid-auto-rows', `${COLUMN_STACK_ROW_PX}px`);
    style.setProperty('grid-auto-flow', 'row dense');
    style.setProperty('row-gap', '0px');
    style.setProperty('align-items', 'start');
    // Writes, then reads, then writes: one layout for the whole list instead of one per card.
    items.forEach((item, index) => {
      let column = this.columns.get(item);
      if (column === undefined) {
        column = index % this.columnCount;
        this.columns.set(item, column);
      }
      item.style.setProperty('grid-column', `${column + 1}`);
    });
    // The layout height, untransformed: an enter/leave animation's scale must not change a card's span.
    const heights = items.map((item) => item.offsetHeight);
    items.forEach((item, index) => {
      item.style.setProperty('grid-row-end', `span ${rowSpanOf(heights[index] ?? 0, this.gap)}`);
    });
  }

  private observe(items: readonly HTMLElement[]): void {
    if (this.sizes === null) {
      return;
    }
    const present = new Set<Element>(items);
    for (const element of [...this.watched]) {
      if (!present.has(element)) {
        this.sizes.unobserve(element);
        this.watched.delete(element);
      }
    }
    for (const item of items) {
      if (!this.watched.has(item)) {
        this.sizes.observe(item);
        this.watched.add(item);
      }
    }
  }

  private reset(items: readonly HTMLElement[]): void {
    for (const name of ['grid-auto-rows', 'grid-auto-flow', 'row-gap', 'align-items']) {
      this.host.style.removeProperty(name);
    }
    for (const item of items) {
      item.style.removeProperty('grid-column');
      item.style.removeProperty('grid-row-end');
    }
  }

  private forgetColumns(): void {
    for (const child of this.host.children) {
      this.columns.delete(child);
    }
  }
}
