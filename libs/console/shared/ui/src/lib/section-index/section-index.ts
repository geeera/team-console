import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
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

/**
 * The top 40 % of the viewport: the section reaching into it last is the one being read. A section may hold a later
 * entry's section (a project's dispatch inside its placement): the inner one, later in the list, wins while it is there.
 */
const READING_BAND = '0px 0px -60% 0px';

/**
 * A long page's section index (#1423 S4b, UX audit O3), for the label column of a `tc-split-section whenNarrow="hide"
 * labelKind="index"`: one link per section with its value under it, the section being read marked `aria-current`.
 * A link does not navigate by itself; the page answers `picked` (unfold the section, scroll to it, focus its heading),
 * since only the page knows what its sections need. Without `IntersectionObserver` the mark follows the picks alone.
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

  readonly items = input.required<readonly SectionIndexItem[]>();
  /** The navigation landmark's name, e.g. «Разделы настройки команды». */
  readonly label = input.required<string>();
  /** The id of the entry the owner picked; the page brings that section into view. */
  readonly picked = output<string>();

  /** The section being read, `null` until one is known. */
  readonly current = signal<string | null>(null);

  private observer: IntersectionObserver | null = null;
  private readonly inBand = new Set<string>();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.observer?.disconnect());
    effect(() => {
      const ids = this.items().map((item) => item.id);
      // The sections render with the page, after this component: observe them once they are in the DOM.
      afterNextRender(() => this.observe(ids), { injector: this.injector });
    });
  }

  protected pick(event: Event, id: string): void {
    event.preventDefault();
    this.current.set(id);
    this.picked.emit(id);
  }

  private observe(ids: readonly string[]): void {
    this.observer?.disconnect();
    this.inBand.clear();
    if (typeof IntersectionObserver === 'undefined') {
      return;
    }
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            this.inBand.add(entry.target.id);
          } else {
            this.inBand.delete(entry.target.id);
          }
        }
        const reading = ids.filter((id) => this.inBand.has(id)).at(-1);
        if (reading !== undefined) {
          this.current.set(reading);
        }
      },
      { rootMargin: READING_BAND },
    );
    for (const id of ids) {
      const target = document.getElementById(id);
      if (target !== null) {
        this.observer.observe(target);
      }
    }
  }
}
