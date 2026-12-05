import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { DomSanitizer } from '@angular/platform-browser';
import { isConsoleLang, TranslocoService } from '@console/shared/i18n';
import {
  DESIGN_PROTOCOL_VERSION,
  DESIGN_RENDERER_PATH,
  designNodeIdsOf,
  isFromRenderer,
  parseRendererMessage,
  type DesignHostMessage,
  type DesignDocReasonCode,
  type DesignLang,
  type DesignMotion,
  type DesignNodeBox,
  type DesignRenderFailure,
  type DesignRenderMode,
  type DesignTheme,
} from '@shared/contracts';

export interface DesignFrameSize {
  readonly w: number;
  readonly h: number;
}

export interface DesignTextEdit {
  readonly id: string;
  readonly text: string;
}

export interface DesignRenderFailureEvent {
  readonly reason: DesignRenderFailure;
  /** The `tc-design/v1` check's code for `doc-invalid`, to word in the console's copy; else `null`. */
  readonly code: DesignDocReasonCode | null;
  /** The offending name, plain text, for interpolation only. */
  readonly value: string;
}

/**
 * One frame of a `tc-design/v1` document drawn live by the design renderer (#780 S3, addendum §2), in a sandboxed
 * iframe of exactly the frame's size, so the kit's phone styles see a phone. The frame follows its own `theme`,
 * never the app's.
 *
 * Isolation is static and not configurable: the `src` is the fixed renderer path of this origin, `sandbox` is
 * `allow-scripts` alone (an opaque origin: no cookies, no storage, no `/api`, no top navigation), no features are
 * delegated and no referrer is sent. The renderer gets the document, the frame, the theme, the language and the mode,
 * and nothing of the app. Its answers are taken only from this iframe's window at the opaque origin, and only about
 * ids of the frame that was sent; a stale render's answer is dropped.
 *
 * Presentational for assistive tech (addendum §7): the layers panel is the accessible model of the frame.
 *
 * ```html
 * <tc-design-renderer-frame [doc]="doc" frameId="f-phone" [size]="{ w: 375, h: 812 }" theme="dark"
 *   [title]="frameName" mode="edit" (selected)="select($event)" (boxes)="boxes.set($event)" />
 * ```
 */
@Component({
  selector: 'tc-design-renderer-frame',
  template: `
    <!-- Static isolation (addendum Q2): the sandbox, allow and referrer policy never change per frame. -->
    <iframe
      #view
      class="drf__view"
      data-testid="design-renderer-frame"
      [src]="src"
      [title]="title()"
      [style.width.px]="size().w"
      [style.height.px]="size().h"
      sandbox="allow-scripts"
      allow=""
      referrerpolicy="no-referrer"
      aria-hidden="true"
      tabindex="-1"
    ></iframe>
  `,
  styles: `
    :host {
      display: block;
      overflow: hidden;
    }

    .drf__view {
      display: block;
      border: 0;
      background: transparent;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DesignRendererFrame {
  /** The `tc-design/v1` document, as read from the repository; the renderer checks it before drawing. */
  readonly doc = input.required<unknown>();
  readonly frameId = input.required<string>();
  /** The frame's device size in CSS pixels; the iframe is exactly this big. */
  readonly size = input.required<DesignFrameSize>();
  readonly theme = input<DesignTheme>('light');
  /** The owner's motion setting for the frame; still by default, so a board of live frames does not move. */
  readonly motion = input<DesignMotion>('reduce');
  readonly mode = input<DesignRenderMode>('view');
  /** The frame's name, already translated; the iframe's accessible title. */
  readonly title = input.required<string>();

  /** Every drawn node's box in frame pixels, after each render and each settled layout. */
  readonly boxes = output<readonly DesignNodeBox[]>();
  readonly failed = output<DesignRenderFailureEvent>();
  readonly selected = output<string>();
  readonly hovered = output<string | null>();
  readonly textEdited = output<DesignTextEdit>();

  // The one resource this component frames: a constant of this origin, never an input.
  protected readonly src = inject(DomSanitizer).bypassSecurityTrustResourceUrl(DESIGN_RENDERER_PATH);

  private readonly view = viewChild.required<ElementRef<HTMLIFrameElement>>('view');
  private readonly transloco = inject(TranslocoService);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  private readonly knownIds = computed(() => designNodeIdsOf(this.doc(), this.frameId()));
  private ready = false;
  private readonly loggedDrops = new Set<string>();
  private seq = 0;
  private sentTheme: DesignTheme | null = null;

  constructor() {
    const window = inject(DOCUMENT).defaultView;
    const onMessage = (event: MessageEvent): void => this.receive(event);
    window?.addEventListener('message', onMessage);
    inject(DestroyRef).onDestroy(() => window?.removeEventListener('message', onMessage));

    // A new document, frame, mode or language is a new render; a theme alone is a cheap switch.
    effect(() => {
      const render = {
        doc: this.doc(),
        frameId: this.frameId(),
        mode: this.mode(),
        motion: this.motion(),
        lang: this.lang(),
      };
      untracked(() => this.render(render.doc, render.frameId, render.mode));
    });
    effect(() => {
      const theme = this.theme();
      untracked(() => {
        if (this.ready && this.sentTheme !== null && this.sentTheme !== theme) {
          this.sentTheme = theme;
          this.post({ kind: 'tc-design:theme', v: DESIGN_PROTOCOL_VERSION, theme });
        }
      });
    });
  }

  private render(doc: unknown, frameId: string, mode: DesignRenderMode): void {
    if (!this.ready) return;
    this.seq += 1;
    const theme = this.theme();
    this.sentTheme = theme;
    this.post({
      kind: 'tc-design:render',
      v: DESIGN_PROTOCOL_VERSION,
      seq: this.seq,
      doc,
      frameId,
      theme,
      motion: this.motion(),
      lang: this.designLang(),
      mode,
    });
  }

  private designLang(): DesignLang {
    const lang = this.lang();
    return isConsoleLang(lang) ? lang : 'ru';
  }

  /**
   * To the renderer's window only. The target origin must be `*`: a sandboxed document's origin is opaque and has no
   * name to address. What goes out is the design document and the view settings, never app data or credentials.
   */
  private post(message: DesignHostMessage): void {
    this.view().nativeElement.contentWindow?.postMessage(message, '*');
  }

  /** Once per kind and frame, by name only: a misbehaving renderer must not flood the log, and its data is never logged. */
  private dropped(name: 'renderer-origin' | 'renderer-message-invalid'): void {
    if (this.loggedDrops.has(name)) return;
    this.loggedDrops.add(name);
    console.warn(`design renderer: dropped a message (${name})`);
  }

  private receive(event: MessageEvent): void {
    const frameWindow = this.view().nativeElement.contentWindow;
    const fromFrame = frameWindow !== null && event.source === frameWindow;
    if (!fromFrame) return; // Another window's traffic (an extension, another frame) is not ours to judge.
    if (!isFromRenderer({ origin: event.origin, fromFrame })) {
      this.dropped('renderer-origin');
      return;
    }
    const message = parseRendererMessage(event.data, this.knownIds());
    if (message === null) {
      this.dropped('renderer-message-invalid');
      return;
    }
    switch (message.kind) {
      case 'tc-design:ready':
        // Also after the frame reloaded itself: it starts empty, so it gets the current render again.
        this.ready = true;
        this.render(this.doc(), this.frameId(), this.mode());
        return;
      case 'tc-design:rendered':
        if (message.seq === this.seq) this.boxes.emit(message.boxes);
        return;
      case 'tc-design:failed':
        if (message.seq === this.seq) {
          this.failed.emit({ reason: message.reason, code: message.code, value: message.value });
        }
        return;
      case 'tc-design:select':
        if (this.mode() === 'edit') this.selected.emit(message.id);
        return;
      case 'tc-design:hover':
        if (this.mode() === 'edit') this.hovered.emit(message.id);
        return;
      case 'tc-design:edit-text':
        if (this.mode() === 'edit') this.textEdited.emit({ id: message.id, text: message.text });
        return;
    }
  }
}
