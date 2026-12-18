import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import type { EdgePath } from '../edge-path';

const LOOKS = ['idle', 'active', 'warning', 'off'] as const;

/**
 * The graph's edges (#781 S3): one decorative SVG behind the nodes, measured from them by the screen, and light
 * particles travelling along the active ones while the run moves. Hidden from assistive technology: each node's name
 * already says which stages come next.
 */
@Component({
  selector: 'tc-team-graph-edges',
  imports: [TranslocoPipe],
  template: `
    <svg class="tg-edges" focusable="false">
      <defs>
        @for (look of looks; track look) {
          <marker
            class="tg-edges__arrow"
            [id]="'tg-arrow-' + look"
            [attr.data-look]="look"
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerUnits="userSpaceOnUse"
            markerWidth="9"
            markerHeight="9"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L8,4 L0,8 z" />
          </marker>
        }
      </defs>
      @for (edge of paths(); track edge.key) {
        <path
          class="tg-edges__edge"
          [attr.data-look]="edge.look"
          [class.tg-edges__edge--dotted]="edge.isDotted"
          [attr.d]="edge.d"
          [attr.marker-end]="'url(#tg-arrow-' + edge.look + ')'"
        />
      }
    </svg>
    @if (isMoving()) {
      @for (edge of activePaths(); track edge.key) {
        @for (particle of particles; track particle) {
          <span
            class="tg-edges__particle"
            [style.offset-path]="pathCss(edge.d)"
            [style.--p]="particle"
          ></span>
        }
      }
    }
    @for (edge of labelled(); track edge.key) {
      @if (edge.label; as label) {
        <span
          class="tg-edges__label"
          [class.tg-edges__label--active]="edge.look === 'active'"
          [class.tg-edges__label--upright]="edge.isLabelUpright"
          [style.left.px]="edge.labelX"
          [style.top.px]="edge.labelY"
          >{{ label.key | transloco: label.params }}</span
        >
      }
    }
  `,
  styleUrl: './team-graph-edges.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
})
export class TeamGraphEdges {
  readonly paths = input.required<readonly EdgePath[]>();
  readonly isMoving = input(false);

  protected readonly looks = LOOKS;
  protected readonly particles = [0, 1, 2] as const;
  protected readonly activePaths = computed(() => this.paths().filter((edge) => edge.look === 'active'));
  protected readonly labelled = computed(() => this.paths().filter((edge) => edge.label !== null));

  protected pathCss(d: string): string {
    return `path("${d}")`;
  }
}
