import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import type { BoardShot, SlotLayout } from '@console/entities/design-board';
import { DesignRendererFrame } from '@console/entities/design';
import { TranslocoPipe } from '@console/shared/i18n';
import {
  DESIGN_DEVICE_SIZE,
  designFileUrlOf,
  type DesignBoardFeatureDto,
  type DesignBoardScreenDto,
  type DesignSize,
} from '@shared/contracts';
import { QueuedImage } from './image-load-queue';

type LiveShot = Extract<BoardShot, { kind: 'live' }>;

function sizeOf(shot: LiveShot): DesignSize {
  const device = shot.frame.device;
  return typeof device === 'string' ? DESIGN_DEVICE_SIZE[device] : device;
}

/**
 * One slot of a frame (spec B4): a screenshot through the design file route, or a live frame through the sandboxed
 * renderer (#780 S3) scaled into the slot, its snapshot shown until the document arrives or when it fails. Images
 * load through the board's `ImageLoadQueue`, six at a time. The shot is a stop of the board's roving tab order; the
 * canvas owns the keys. A screen that did not load says so and offers a retry; one over the size cap links to the
 * file on GitHub (spec C3).
 */
@Component({
  selector: 'tc-canvas-slot',
  imports: [DesignRendererFrame, QueuedImage, TranslocoPipe],
  templateUrl: './canvas-slot.html',
  styleUrl: './canvas-slot.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[style.left.px]': 'slot().x',
    '[style.top.px]': 'slot().y',
    '[style.width.px]': 'slot().w',
    '[style.height.px]': 'slot().h',
    '[class.cs--phone]': 'slot().device === "phone"',
    '[class.cs--picked]': 'slot().isPicked',
    '[class.cs--selected]': 'selected()',
    '[class.cs--missing]': 'slot().front === null',
  },
})
export class CanvasSlot {
  readonly slot = input.required<SlotLayout>();
  readonly feature = input.required<DesignBoardFeatureDto>();
  readonly slug = input.required<string>();
  /** The shot's accessible name: feature, stamp, state, device and theme (addendum §7). */
  readonly name = input('');
  readonly isTabStop = input(false);
  readonly selected = input(false);
  readonly showCaption = input(false);
  /** The live document to draw; `null` keeps the snapshot (over the live budget, still loading, another round). */
  readonly liveDocument = input<unknown>(null);

  readonly activate = output<void>();
  readonly openShot = output<void>();
  readonly focused = output<void>();

  protected readonly failedImages = signal<ReadonlySet<string>>(new Set());
  protected readonly liveFailed = signal(false);

  protected readonly front = computed(() => this.slot().front);
  protected readonly live = computed(() => {
    const front = this.front();
    return front?.kind === 'live' ? front : null;
  });
  protected readonly liveSize = computed(() => {
    const live = this.live();
    return live === null ? null : sizeOf(live);
  });
  protected readonly liveScale = computed(() => {
    const size = this.liveSize();
    return size === null ? 1 : this.slot().w / size.w;
  });
  protected readonly drawsLive = computed(() => this.liveDocument() !== null && !this.liveFailed());

  /** The image a shot can show without the renderer: its screenshot, or a live frame's snapshot. */
  protected imageOf(shot: BoardShot): DesignBoardScreenDto | null {
    return shot.kind === 'screen' ? shot.screen : shot.snapshot;
  }

  protected srcOf(screen: DesignBoardScreenDto): string {
    const feature = this.feature();
    return designFileUrlOf(this.slug(), feature.issue, feature.sha, screen.path);
  }

  /** The repository's page for the file at the feature's commit, from the issue page's owner and name. */
  protected blobUrlOf(screen: DesignBoardScreenDto): string {
    const feature = this.feature();
    const repo = feature.links.issueUrl.replace(/\/issues\/\d+$/, '');
    return `${repo}/blob/${feature.sha}/${screen.path.split('/').map(encodeURIComponent).join('/')}`;
  }

  protected isFailed(screen: DesignBoardScreenDto): boolean {
    return this.failedImages().has(this.srcOf(screen));
  }

  protected markFailed(screen: DesignBoardScreenDto): void {
    this.failedImages.update((failed) => new Set(failed).add(this.srcOf(screen)));
  }

  /** The `<img>` is drawn anew, so the browser asks again: a failed answer is not cached. */
  protected retry(screen: DesignBoardScreenDto): void {
    const src = this.srcOf(screen);
    this.failedImages.update((failed) => new Set([...failed].filter((item) => item !== src)));
  }
}
