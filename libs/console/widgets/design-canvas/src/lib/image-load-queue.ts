import { Directive, effect, ElementRef, inject, input, untracked } from '@angular/core';

/** At most this many board images load at once (spec §0 Q7): a fly over many frames never floods the file route. */
export const IMAGE_LOAD_LIMIT = 6;

/** A place in the queue: released once its image has loaded, failed or left the board, whichever comes first. */
export interface ImageLoadTicket {
  release(): void;
}

/**
 * A first-come queue of image loads with a fixed number of places. A load starts when it gets a place and gives it
 * back on release; a load released while it still waits never starts.
 */
export class ImageLoadQueue {
  private active = 0;
  private readonly waiting = new Set<() => void>();

  constructor(private readonly limit = IMAGE_LOAD_LIMIT) {}

  /** `start` runs now when a place is free, else once one is. */
  request(start: () => void): ImageLoadTicket {
    let state: 'waiting' | 'loading' | 'done' = 'waiting';
    const begin = (): void => {
      state = 'loading';
      this.active += 1;
      start();
    };
    if (this.active < this.limit) begin();
    else this.waiting.add(begin);
    return {
      release: () => {
        if (state === 'waiting') this.waiting.delete(begin);
        if (state === 'loading') {
          this.active -= 1;
          this.next();
        }
        state = 'done';
      },
    };
  }

  private next(): void {
    for (const begin of this.waiting) {
      if (this.active >= this.limit) return;
      this.waiting.delete(begin);
      begin();
    }
  }
}

/**
 * `<img [tcQueuedSrc]>`: the image asks the board's `ImageLoadQueue` for a place and only then gets its `src`. No
 * `loading="lazy"` with it: the board draws only the frames in view, and a lazy image the browser holds back would
 * keep its place forever.
 */
@Directive({
  selector: 'img[tcQueuedSrc]',
  host: { '(load)': 'settle()', '(error)': 'settle()' },
})
export class QueuedImage {
  readonly tcQueuedSrc = input.required<string>();

  private readonly queue = inject(ImageLoadQueue);
  private readonly image = inject<ElementRef<HTMLImageElement>>(ElementRef).nativeElement;
  private ticket: ImageLoadTicket | null = null;

  constructor() {
    effect((onCleanup) => {
      const src = this.tcQueuedSrc();
      const ticket = untracked(() => this.queue.request(() => this.image.setAttribute('src', src)));
      this.ticket = ticket;
      onCleanup(() => ticket.release());
    });
  }

  protected settle(): void {
    this.ticket?.release();
  }
}
