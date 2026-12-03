import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core';
import type { Lang } from '../canvas.model';
import { DEVICE_SIZE, type DesignFrame } from './design-doc';
import { LiveNode } from './live-node';
import { LiveSession } from './live-session';

// #780 «Живые блоки»: one frame drawn live and read-only at a scale, for the board's slots. In production this is the
// sandboxed renderer iframe of spec addendum §2; the prototype renders in the page (phone frames therefore get the
// window's media queries, and the theme is the app's: both are the D2/D3 changes the spec lists).

@Component({
  selector: 'tc-live-frame',
  imports: [LiveNode],
  providers: [LiveSession],
  template: `
    <div
      class="lf__device"
      [style.width.px]="size().w"
      [style.height.px]="size().h"
      [style.transform]="'scale(' + scale() + ')'"
    >
      <tc-live-node [node]="frame().root" />
    </div>
  `,
  styles: `
    :host {
      position: relative;
      display: block;
      overflow: hidden;
      pointer-events: none;
    }

    .lf__device {
      position: absolute;
      top: 0;
      left: 0;
      overflow: hidden;
      transform-origin: 0 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--font-body);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[style.width.px]': 'size().w * scale()',
    '[style.height.px]': 'size().h * scale()',
    'aria-hidden': 'true',
  },
})
export class LiveFrame {
  readonly frame = input.required<DesignFrame>();
  readonly scale = input(1);
  readonly lang = input<Lang>('ru');

  private readonly session = inject(LiveSession);
  protected readonly size = computed(() => DEVICE_SIZE[this.frame().device]);

  constructor() {
    effect(() => {
      this.session.load(this.frame(), false);
      this.session.lang.set(this.lang());
    });
  }
}
