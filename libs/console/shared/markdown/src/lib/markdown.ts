import { DOCUMENT } from '@angular/common';
import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  PendingTasks,
  signal,
  untracked,
  ViewEncapsulation,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoPipe, TranslocoPluralPipe, TranslocoService } from '@console/shared/i18n';
import { Button } from '@console/shared/ui';
import type { RenderedMarkdown } from './rendered-markdown';
import {
  hiddenLinkRowCount,
  LINK_ROWS_SHOWN,
  replySegmentsOf,
  visibleLinkRows,
  type LinkRow,
  type ReplySegment,
} from './reply-segments';

/**
 * Untrusted markdown as prose. The renderer (marked + DOMPurify) is loaded only when a `tc-markdown` is on screen, so
 * screens without one never download it; until it is there (or if it cannot load) the text shows as plain text. The
 * HTML comes only from `renderMarkdown`, and Angular's own sanitiser still runs on `[innerHTML]`; nothing here
 * bypasses it.
 *
 * With `reply` (#1643, the PM's replies) the same HTML is laid out for reading: a list of three or more items that each
 * begin with a link becomes link rows (title, site, note), more than six rows fold behind «Показать ещё N», and a table
 * scrolls in a named box of its own. The rows and the button are this template's, never part of the HTML string, and
 * their hrefs are the hardened ones the renderer left. Without `reply` nothing changes for the question cards.
 */
@Component({
  selector: 'tc-markdown',
  imports: [Button, TranslocoPipe, TranslocoPluralPipe],
  template: `
    @if (segments(); as segments) {
      <div class="tc-markdown tc-markdown--reply">
        @for (segment of segments; track $index) {
          @if (segment.kind === 'html') {
            <div class="tc-markdown__part" [innerHTML]="segment.html"></div>
          } @else {
            <div class="tc-markdown__part" [attr.data-segment]="$index">
              <ul class="tc-markdown__links" data-testid="markdown-links">
                @for (row of visibleRowsOf(segment.rows, $index); track $index) {
                  <li class="tc-markdown__row">
                    <a
                      class="tc-markdown__row-title"
                      [attr.href]="row.href"
                      [attr.target]="isOutside(row.href) ? '_blank' : null"
                      [attr.rel]="isOutside(row.href) ? 'noopener noreferrer' : null"
                      >{{ row.title }}</a
                    >
                    @if (row.host; as host) {
                      <span class="tc-markdown__row-host">{{ host }}</span>
                    }
                    @if (row.note; as note) {
                      <span class="tc-markdown__row-note">{{ note }}</span>
                    }
                  </li>
                }
              </ul>
              @if (hiddenRowsOf(segment.rows, $index); as hidden) {
                <button
                  tc-button
                  size="sm"
                  variant="quiet"
                  type="button"
                  class="tc-markdown__more"
                  data-testid="markdown-more-links"
                  [attr.aria-label]="'ui.markdown.showMoreLinks' | translocoPlural: hidden"
                  (click)="expand($index)"
                >
                  {{ 'ui.markdown.showMore' | transloco: { n: hidden } }}
                </button>
              }
            </div>
          }
        }
      </div>
    } @else if (html(); as html) {
      <div class="tc-markdown" [innerHTML]="html"></div>
    } @else {
      <p class="tc-markdown tc-markdown--plain">{{ text() }}</p>
    }
  `,
  styleUrl: './markdown.css',
  // The rendered elements carry no component attributes, so the prose styles are scoped by the class instead.
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-markdown-host' },
})
export class Markdown {
  private readonly pendingTasks = inject(PendingTasks);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly transloco = inject(TranslocoService);

  readonly text = input.required<string>();
  /** Laid out as a reply (#1643): link rows, folded past six, tables in their own box. Off for a card's details. */
  readonly reply = input(false, { transform: booleanAttribute });
  /** Every render's result, for callers that need the links (the preview of a design or demo card). */
  readonly rendered = output<RenderedMarkdown>();

  protected readonly html = signal<string | null>(null);
  private readonly imageLabel = toSignal(this.transloco.selectTranslate('ui.markdown.image'), {
    initialValue: '',
  });
  /** Re-read on a language switch, so a table's name follows the interface language. */
  private readonly tableLabel = toSignal(this.transloco.selectTranslate('ui.markdown.table', { n: 0 }), {
    initialValue: '',
  });
  /** The link lists the reader opened, by segment index; a new render starts folded again. */
  private readonly expanded = signal<ReadonlySet<number>>(new Set());
  private renderToken = 0;

  protected readonly segments = computed((): readonly ReplySegment[] | null => {
    const html = this.html();
    if (!this.reply() || html === null) {
      return null;
    }
    // Read for the dependency alone: the label is translated per table below.
    this.tableLabel();
    return replySegmentsOf(html, this.document, {
      tableLabelOf: (n) => this.transloco.translate('ui.markdown.table', { n }),
    });
  });

  constructor() {
    effect(() => {
      const text = this.text();
      const imageLabel = this.imageLabel();
      untracked(() => {
        void this.pendingTasks.run(() => this.render(text, imageLabel));
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.renderToken += 1;
    });
  }

  protected visibleRowsOf(rows: readonly LinkRow[], segment: number): readonly LinkRow[] {
    return visibleLinkRows(rows, this.expanded().has(segment));
  }

  protected hiddenRowsOf(rows: readonly LinkRow[], segment: number): number {
    return hiddenLinkRowCount(rows, this.expanded().has(segment));
  }

  /**
   * Only a web link opens a tab from a link row; an in-page or a mail link opens in place. The prose renderer's rule
   * (`hardenLinks`) differs: it gives every link but an in-page one a tab, a mail link included.
   */
  protected isOutside(href: string): boolean {
    return href.startsWith('https:');
  }

  /** Opens the folded rows; focus moves to the first of them, since the button it was on is gone. */
  protected expand(segment: number): void {
    this.expanded.update((open) => new Set([...open, segment]));
    afterNextRender(
      () => {
        const links = this.host.nativeElement.querySelectorAll<HTMLAnchorElement>(
          `[data-segment="${String(segment)}"] .tc-markdown__row-title`,
        );
        links[LINK_ROWS_SHOWN]?.focus();
      },
      { injector: this.injector },
    );
  }

  private async render(text: string, imageLabel: string): Promise<void> {
    const token = ++this.renderToken;
    let renderer: typeof import('./render-markdown');
    try {
      renderer = await import('./render-markdown');
    } catch (error: unknown) {
      // A chunk that cannot load (offline, a stale deploy) leaves the plain text, which is safe to read.
      console.warn('markdown: renderer unavailable, showing plain text', error);
      return;
    }
    if (token !== this.renderToken) {
      return;
    }
    const result = renderer.renderMarkdown(text, { imageLabel });
    this.expanded.set(new Set());
    this.html.set(result.html);
    this.rendered.emit(result);
  }
}
