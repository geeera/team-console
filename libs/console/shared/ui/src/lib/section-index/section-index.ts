import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
} from '@angular/core';

/** One entry of a page's section index: the id of the section it jumps to, its title and its value in one line. */
export interface SectionIndexItem {
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
}

/** Slack on the reading line, so a section brought to the top by its own jump counts as passed it. */
const LINE_SLACK_PX = 8;
/** How long a pick waits for the scroll its jump causes (the page may scroll after its next render). */
const PICK_WAIT_MS = 1000;
/** How long that scroll may go quiet before the pick stops holding (no `scrollend` in older Safari). */
const SETTLE_MS = 200;

/**
 * The section being read (#1423 S4b): the last one whose top has passed the reading line (the scroller's top plus
 * the `--jump-margin` a jump leaves above a heading), the first one while none has, and the last one once the page is
 * scrolled to its end, so a short last section is reachable. `tops` are the sections' tops in index order, `null` for
 * a section not on the page; the answer is an index into `tops`, `-1` when none is on the page.
 */
export function readingSectionOf(tops: readonly (number | null)[], line: number, isAtEnd: boolean): number {
  const present = tops.flatMap((top, at) => (top === null ? [] : [at]));
  if (present.length === 0) {
    return -1;
  }
  if (isAtEnd) {
    return present[present.length - 1] ?? -1;
  }
  let reading = present[0] ?? -1;
  for (const at of present) {
    if ((tops[at] ?? Number.POSITIVE_INFINITY) <= line) {
      reading = at;
    }
  }
  return reading;
}

/**
 * A long page's section index (#1423 S4b, UX audit O3), for the label column of a `tc-split-section whenNarrow="hide"
 * labelKind="index"`: one link per section with its value under it, the section being read (`readingSectionOf`)
 * marked `aria-current`. A link does not navigate by itself; the page answers `picked` (unfold the section, scroll to
 * it, focus its heading), since only the page knows what its sections need. A pick holds the mark through the scroll
 * it causes and until the owner scrolls by hand.
 *
 * ```html
 * <tc-section-index tcSplitLabel [label]="'…' | transloco" [items]="index()" (picked)="goTo($event)" />
 * ```
 */
@Component({
  selector: 'tc-section-index',
  template: `
    <nav class="tc-section-index" data-testid="section-index" [attr.aria-label]="label()">
      <ul class="tc-section-index__list">
        @for (item of items(); track item.id) {
          <li class="tc-section-index__item" [class.tc-section-index__item--current]="current() === item.id">
            <a
              class="tc-section-index__link"
              [href]="'#' + item.id"
              [attr.aria-current]="current() === item.id ? 'location' : null"
              [attr.data-testid]="'section-index-' + item.id"
              (click)="pick($event, item.id)"
              >{{ item.title }}</a
            >
            @if (item.summary) {
              <span class="tc-section-index__summary">{{ item.summary }}</span>
            }
          </li>
        }
      </ul>
    </nav>
  `,
  styleUrl: './section-index.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SectionIndex {
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly items = input.required<readonly SectionIndexItem[]>();
  /** The navigation landmark's name, e.g. «Разделы настройки команды». */
  readonly label = input.required<string>();
  /** The id of the entry the owner picked; the page brings that section into view. */
  readonly picked = output<string>();

  /** The section being read, `null` until one is known. */
  readonly current = signal<string | null>(null);

  /** Where the page scrolls: `undefined` until attached, `null` for the document. */
  private scroller: HTMLElement | null | undefined = undefined;
  private frame: number | null = null;
  /** While set, a pick holds the mark: the scroll its jump causes is not the owner's. */
  private settle: ReturnType<typeof setTimeout> | null = null;
  private readonly onScroll = (): void => this.scrolled();
  private readonly onScrollEnd = (): void => this.release();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.detach());
    effect(() => {
      this.items();
      // The sections render with the page, after this component: read them once they are in the DOM.
      afterNextRender(() => this.attach(), { injector: this.injector });
    });
  }

  protected pick(event: Event, id: string): void {
    event.preventDefault();
    this.current.set(id);
    this.hold(PICK_WAIT_MS);
    this.picked.emit(id);
  }

  private attach(): void {
    const scroller = scrollerOf(this.host.nativeElement);
    if (scroller !== this.scroller) {
      this.detach();
      this.scroller = scroller;
      const target: HTMLElement | Window = scroller ?? window;
      target.addEventListener('scroll', this.onScroll, { passive: true });
      target.addEventListener('scrollend', this.onScrollEnd, { passive: true });
    }
    if (this.settle === null) {
      this.mark();
    }
  }

  private detach(): void {
    if (this.scroller !== undefined) {
      const target: HTMLElement | Window = this.scroller ?? window;
      target.removeEventListener('scroll', this.onScroll);
      target.removeEventListener('scrollend', this.onScrollEnd);
      this.scroller = undefined;
    }
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    if (this.settle !== null) {
      clearTimeout(this.settle);
      this.settle = null;
    }
  }

  private scrolled(): void {
    if (this.settle !== null) {
      this.hold(SETTLE_MS);
      return;
    }
    if (this.frame === null) {
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.mark();
      });
    }
  }

  /** (Re)starts the quiet window after which a pick stops holding; every scroll of the jump restarts it. */
  private hold(ms: number): void {
    if (this.settle !== null) {
      clearTimeout(this.settle);
    }
    this.settle = setTimeout(() => this.release(), ms);
  }

  private release(): void {
    if (this.settle !== null) {
      clearTimeout(this.settle);
      this.settle = null;
    }
  }

  private mark(): void {
    const items = this.items();
    const scroller = this.scroller ?? null;
    const viewTop = scroller === null ? 0 : scroller.getBoundingClientRect().top;
    const jumpMargin =
      parseFloat(getComputedStyle(this.host.nativeElement).getPropertyValue('--jump-margin')) || 0;
    const page = scroller ?? document.scrollingElement ?? document.documentElement;
    const isAtEnd = page.scrollTop > 0 && page.scrollTop + page.clientHeight >= page.scrollHeight - 1;
    const tops = items.map((item) => document.getElementById(item.id)?.getBoundingClientRect().top ?? null);
    const reading = readingSectionOf(tops, viewTop + jumpMargin + LINE_SLACK_PX, isAtEnd);
    const id = items[reading]?.id;
    if (id !== undefined) {
      this.current.set(id);
    }
  }
}

/** The nearest ancestor that scrolls its content (the shell's `<main>`), `null` for the document itself. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') {
      return node;
    }
  }
  return null;
}
