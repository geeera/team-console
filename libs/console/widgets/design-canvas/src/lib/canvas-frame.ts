import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { FrameLayout } from '@console/entities/design-board';
import { TranslocoPipe } from '@console/shared/i18n';
import { Icon } from '@console/shared/ui';

/**
 * One feature's frame on the canvas (#780 S5, spec B1): the heading (a stop of the board's roving tab order), the
 * «Живой» / «Скриншоты» mark, the stamp in words with an icon, the link chips and the round stack behind it. At
 * «Карта» the frame reads as a block with its number, title and stamp. Its screens are drawn by the canvas, beside it.
 */
@Component({
  selector: 'tc-canvas-frame',
  imports: [Icon, TranslocoPipe],
  templateUrl: './canvas-frame.html',
  styleUrl: './canvas-frame.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[style.left.px]': 'frame().x',
    '[style.top.px]': 'frame().y',
    '[style.width.px]': 'frame().w',
    '[style.height.px]': 'frame().h',
    '[class.cf--selected]': 'selected()',
    '[class.cf--dimmed]': 'frame().isDimmed',
    '[attr.data-stamp]': 'frame().feature.stamp',
  },
})
export class CanvasFrame {
  readonly frame = input.required<FrameLayout>();
  /** The heading's accessible name: number, title, stamp and screen count. */
  readonly name = input.required<string>();
  readonly selected = input(false);
  /** The heading holds the board's one tab stop. */
  readonly isTabStop = input(false);

  readonly selectFrame = output<void>();
  readonly fitFrame = output<void>();
  readonly focused = output<void>();
  readonly openInteractive = output<void>();
  readonly toggleRounds = output<void>();
}
