import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';
import { isFromConsole, type DesignRendererMessage } from '@shared/contracts';

/**
 * The renderer's only way out: `postMessage` to the window that framed it, addressed to the renderer's own URL
 * origin, so a page that is not the console (a frame navigated away, a page framing this one) never receives it.
 * `location.origin` is the URL's origin; the sandboxed document's own origin is opaque (`self.origin === 'null'`).
 */
@Injectable({ providedIn: 'root' })
export class RendererChannel {
  private readonly window = inject(DOCUMENT).defaultView;

  /** Framed at all? Opened as a page of its own, the renderer has nobody to talk to and draws nothing. */
  get isFramed(): boolean {
    return this.window !== null && this.window.parent !== this.window;
  }

  post(message: DesignRendererMessage): void {
    if (this.window !== null && this.isFramed) {
      this.window.parent.postMessage(message, this.window.location.origin);
    }
  }

  /** The console's messages only: from the parent, on the renderer's own URL origin. */
  accepts(event: MessageEvent): boolean {
    const window = this.window;
    return (
      window !== null &&
      this.isFramed &&
      isFromConsole({
        origin: event.origin,
        fromParent: event.source === window.parent,
        ownUrlOrigin: window.location.origin,
      })
    );
  }
}
