import { DOCUMENT } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { TranslocoService } from '@console/shared/i18n';
import {
  checkDesignDoc,
  DESIGN_EDIT_TEXT_MAX,
  DESIGN_FAILURE_DETAIL_MAX,
  DESIGN_PROTOCOL_VERSION,
  parseHostMessage,
  type DesignDocReason,
  type DesignFrame,
  type DesignMotion,
  type DesignNodeBox,
  type DesignRenderFailure,
  type DesignRenderMessage,
  type DesignRenderMode,
  type DesignTheme,
} from '@shared/contracts';
import { firstValueFrom } from 'rxjs';
import { DesignNodeView } from './node/design-node';
import { RendererChannel } from './renderer-channel';

const v = DESIGN_PROTOCOL_VERSION;

/**
 * The design renderer (#780 S3, addendum §2): draws one frame of a `tc-design/v1` document with the real kit, at the
 * iframe's size, in the theme the console names (never the app's). It reads nothing but the console's messages,
 * re-checks the document itself, and answers with node boxes after every render and with the owner's gestures in
 * `edit` mode. The frame's own `:root` carries `data-theme`, so the kit's tokens apply as they do in the app.
 */
@Component({
  selector: 'tc-renderer-root',
  imports: [DesignNodeView],
  template: `
    @for (shown of frames(); track shown.key) {
      <tc-design-node class="rr__root" [node]="shown.frame.root" [editingId]="editingId()" />
    }
  `,
  styles: `
    :host {
      display: block;
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
      font-family: var(--font-body);
    }

    :host(.rr--edit) {
      cursor: default;
    }

    .rr__root {
      min-height: 100vh;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.rr--edit]': 'mode() === "edit"',
    '(click)': 'onClick($event)',
    '(dblclick)': 'onDoubleClick($event)',
    '(mouseover)': 'onHover($event)',
    '(mouseleave)': 'onLeave()',
    '(keydown)': 'onKey($event)',
    '(focusout)': 'onFocusOut($event)',
  },
})
export class RendererRoot {
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly channel = inject(RendererChannel);
  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);

  /** One entry at most; the key re-creates the tree on every render, so an in-place edit never outlives it. */
  protected readonly frames = signal<readonly { readonly key: number; readonly frame: DesignFrame }[]>([]);
  protected readonly mode = signal<DesignRenderMode>('view');
  protected readonly editingId = signal<string | null>(null);
  private seq = 0;
  private key = 0;
  private hoverId: string | null = null;
  private editOriginal = '';

  constructor() {
    const window = this.document.defaultView;
    if (window === null) return;
    const onMessage = (event: MessageEvent): void => {
      if (this.channel.accepts(event)) {
        void this.receive(event.data);
      }
    };
    window.addEventListener('message', onMessage);
    // Fonts arriving late move every box: answer again with the settled layout.
    const resize = new ResizeObserver(() => this.postBoxes());
    resize.observe(this.host.nativeElement);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('message', onMessage);
      resize.disconnect();
    });
    // Still until the console says otherwise: a canvas of live frames must not animate behind the owner's back.
    this.document.documentElement.dataset['motion'] = 'reduce';
    this.channel.post({ kind: 'tc-design:ready', v });
  }

  private async receive(data: unknown): Promise<void> {
    const message = parseHostMessage(data);
    if (message === null) return;
    if (message.kind === 'tc-design:theme') {
      this.applyTheme(message.theme);
      this.postBoxesAfterRender();
      return;
    }
    await this.render(message);
  }

  private async render(message: DesignRenderMessage): Promise<void> {
    this.seq = message.seq;
    this.applyTheme(message.theme);
    this.applyMotion(message.motion);
    this.mode.set(message.mode);
    this.editingId.set(null);
    this.hoverId = null;
    await this.applyLang(message.lang);
    if (message.seq !== this.seq) return;

    // The console sent it, and the renderer still checks it whole: this is the only check between the document and
    // the kit, and a refusal draws nothing at all.
    const checked = checkDesignDoc(message.doc);
    if (!checked.ok) {
      this.fail(message.seq, 'doc-invalid', checked.reason);
      return;
    }
    const frame = checked.doc.frames.find((candidate) => candidate.id === message.frameId);
    if (frame === undefined) {
      this.fail(message.seq, 'frame-not-found', null);
      return;
    }
    this.key += 1;
    this.frames.set([{ key: this.key, frame }]);
    this.postBoxesAfterRender();
  }

  private fail(seq: number, reason: DesignRenderFailure, why: DesignDocReason | null): void {
    this.frames.set([]);
    this.channel.post({
      kind: 'tc-design:failed',
      v,
      seq,
      reason,
      code: why?.code ?? null,
      value: (why?.value ?? '').slice(0, DESIGN_FAILURE_DETAIL_MAX),
      detail: (why?.detail ?? '').slice(0, DESIGN_FAILURE_DETAIL_MAX),
    });
  }

  /**
   * On the frame's own root element (#1167: the kit's theme blocks answer `[data-theme]` on any element), and on
   * `<html>` so the page behind the frame and the OS-dark block of `:root` agree with it.
   */
  private applyTheme(theme: DesignTheme): void {
    this.document.documentElement.dataset['theme'] = theme;
    this.host.nativeElement.dataset['theme'] = theme;
  }

  private applyMotion(motion: DesignMotion): void {
    this.document.documentElement.dataset['motion'] = motion;
  }

  private async applyLang(lang: string): Promise<void> {
    if (this.transloco.getActiveLang() === lang) return;
    try {
      await firstValueFrom(this.transloco.load(lang));
      this.transloco.setActiveLang(lang);
    } catch (error: unknown) {
      // The kit's own copy stays in the reference language; the design's text is the document's either way.
      console.warn(`design renderer: could not load "${lang}"`, error);
    }
  }

  private postBoxesAfterRender(): void {
    afterNextRender(
      () => {
        void this.document.fonts.ready.then(() => this.postBoxes());
      },
      { injector: this.injector },
    );
  }

  /** Every drawn node's box in frame pixels; a hidden node has none and is left out. */
  private postBoxes(): void {
    if (this.frames().length === 0) return;
    const boxes: DesignNodeBox[] = [];
    const seen = new Set<string>();
    for (const element of this.host.nativeElement.querySelectorAll<HTMLElement>('[data-node]')) {
      const id = element.dataset['node'];
      if (id === undefined || seen.has(id)) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      seen.add(id);
      boxes.push({
        id,
        x: rect.left + window.scrollX,
        y: rect.top + window.scrollY,
        w: rect.width,
        h: rect.height,
      });
    }
    this.channel.post({ kind: 'tc-design:rendered', v, seq: this.seq, boxes });
  }

  // ───────────── gestures (edit mode only) ─────────────

  private nodeIdAt(target: EventTarget | null): string | null {
    const element = target instanceof Element ? target.closest<HTMLElement>('[data-node]') : null;
    return element?.dataset['node'] ?? null;
  }

  protected onClick(event: MouseEvent): void {
    if (this.mode() !== 'edit') return;
    event.preventDefault();
    const id = this.nodeIdAt(event.target);
    if (id !== null && this.editingId() !== id) {
      this.channel.post({ kind: 'tc-design:select', v, id });
    }
  }

  protected onHover(event: MouseEvent): void {
    if (this.mode() !== 'edit') return;
    const id = this.nodeIdAt(event.target);
    if (id !== this.hoverId) {
      this.hoverId = id;
      this.channel.post({ kind: 'tc-design:hover', v, id });
    }
  }

  protected onLeave(): void {
    if (this.mode() !== 'edit' || this.hoverId === null) return;
    this.hoverId = null;
    this.channel.post({ kind: 'tc-design:hover', v, id: null });
  }

  protected onDoubleClick(event: MouseEvent): void {
    if (this.mode() !== 'edit') return;
    const element =
      event.target instanceof Element ? event.target.closest<HTMLElement>('[data-text-node]') : null;
    const id = element?.dataset['textNode'];
    if (element === null || id === undefined) return;
    event.preventDefault();
    this.editOriginal = element.textContent ?? '';
    this.editingId.set(id);
    afterNextRender(
      () => {
        const editable = this.host.nativeElement.querySelector<HTMLElement>(
          `[data-text-node="${CSS.escape(id)}"]`,
        );
        if (editable === null) return;
        editable.focus();
        const range = this.document.createRange();
        range.selectNodeContents(editable);
        const selection = this.document.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      },
      { injector: this.injector },
    );
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.editingId() === null) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      this.endEdit(event.target, true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.endEdit(event.target, false);
    }
  }

  protected onFocusOut(event: FocusEvent): void {
    if (this.editingId() !== null) {
      this.endEdit(event.target, true);
    }
  }

  /**
   * Sends the edit (the console applies it and renders again) or drops it. The tree is re-created either way, so
   * the text the owner typed into the DOM never stays as the source of truth.
   */
  private endEdit(target: EventTarget | null, commit: boolean): void {
    const id = this.editingId();
    if (id === null) return;
    const text = target instanceof HTMLElement ? (target.textContent ?? '') : this.editOriginal;
    this.editingId.set(null);
    const shown = this.frames()[0];
    if (shown !== undefined) {
      this.key += 1;
      this.frames.set([{ key: this.key, frame: shown.frame }]);
    }
    if (commit && text !== this.editOriginal && text.length <= DESIGN_EDIT_TEXT_MAX) {
      this.channel.post({ kind: 'tc-design:edit-text', v, id, text });
    }
    this.postBoxesAfterRender();
  }
}
