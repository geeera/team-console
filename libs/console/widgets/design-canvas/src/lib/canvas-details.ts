import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { FrameLayout } from '@console/entities/design-board';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Icon } from '@console/shared/ui';
import type { DesignBoardDecisionDto } from '@shared/contracts';

/**
 * The selected frame's details beside the canvas on a Mac (spec §2.1 B1): the stamp, «Открыть» for the selected
 * screen, and every link of the feature as a real link. The board's chips are pointer-only, so this panel is where
 * the keyboard reaches the issue, the pull requests and the decisions.
 */
@Component({
  selector: 'tc-canvas-details',
  imports: [Button, Icon, TranslocoPipe],
  template: `
    @let feature = frame().feature;
    <div class="cd__head">
      <span class="cd__num">#{{ feature.issue }}</span>
      <h3 class="cd__title" dir="auto">{{ feature.title }}</h3>
      <button
        type="button"
        class="cd__close"
        [attr.aria-label]="'ui.close' | transloco"
        (click)="closed.emit()"
      >
        <tc-icon name="x" size="sm" />
      </button>
    </div>
    @if (feature.stamp; as stamp) {
      <span class="cd__stamp" [attr.data-stamp]="stamp">{{ 'canvas.stamp.' + stamp | transloco }}</span>
    }
    @if (canOpen()) {
      <button tc-button variant="primary" type="button" data-testid="canvas-open" (click)="openShot.emit()">
        {{ 'canvas.open' | transloco }}
      </button>
    }
    <ul class="cd__links">
      <li>
        <a target="_blank" rel="noopener noreferrer" [href]="feature.links.issueUrl">
          {{ 'canvas.link.issue' | transloco: { n: feature.issue } }}
        </a>
      </li>
      @if (feature.links.designPr; as pr) {
        <li>
          <a target="_blank" rel="noopener noreferrer" [href]="pr.url">
            {{ 'canvas.link.designPr' | transloco: { n: pr.number } }}
          </a>
        </li>
      }
      @for (pr of feature.links.prs ?? []; track pr.number) {
        <!-- Pull requests linked on a console-tracker project open in the console. -->
        <li>
          <a [href]="'/p/' + slug() + '/prs/' + pr.number">
            {{
              (pr.state === 'merged' ? 'canvas.link.mergedPr' : 'canvas.link.pr')
                | transloco: { n: pr.number }
            }}
          </a>
        </li>
      }
      @for (decision of decisions(); track decision.ref) {
        <li>
          <a target="_blank" rel="noopener noreferrer" dir="auto" [href]="decision.url">{{
            decision.title
          }}</a>
        </li>
      }
      @if (feature.interactive) {
        <li>
          <button type="button" class="cd__link" (click)="openInteractive.emit()">
            {{ 'canvas.link.interactive' | transloco }}
          </button>
        </li>
      }
      @if (frame().hiddenRounds > 0 || frame().isExpanded) {
        <li>
          <button
            type="button"
            class="cd__link"
            [attr.aria-expanded]="frame().isExpanded"
            (click)="toggleRounds.emit()"
          >
            {{
              frame().isExpanded
                ? ('canvas.round.fold' | transloco)
                : ('canvas.round.more' | transloco: { n: frame().hiddenRounds })
            }}
          </button>
        </li>
      }
    </ul>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: var(--space-3);
      padding: var(--inset-card);
      border: var(--border-w) solid var(--border);
      border-radius: var(--r-surface);
      background: var(--surface);
    }

    .cd__head {
      display: flex;
      align-items: baseline;
      gap: var(--space-2);
      width: 100%;
    }

    .cd__num {
      color: var(--text-2);
      font-family: var(--font-mono);
      font-size: var(--fs-sm);
    }

    .cd__title {
      margin: 0;
      font-size: var(--fs-md);
    }

    .cd__close {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: var(--control-h-sm);
      min-height: var(--control-h-sm);
      margin-inline-start: auto;
      border: 0;
      border-radius: var(--r-pill);
      background: transparent;
      color: var(--text);
      cursor: pointer;
    }

    .cd__close:hover {
      background: var(--hover);
    }

    .cd__stamp {
      padding: var(--space-1) var(--space-3);
      border: var(--border-w) solid var(--border-strong);
      border-radius: var(--r-pill);
      font-size: var(--fs-sm);
    }

    .cd__stamp[data-stamp='awaiting'] {
      color: var(--warning-text);
      font-weight: var(--fw-semibold);
    }

    .cd__links {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .cd__link {
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--accent-text);
      font: inherit;
      text-decoration: underline;
      cursor: pointer;
    }

    .cd__close:focus-visible,
    .cd__link:focus-visible {
      outline: var(--focus-w) solid var(--focus);
      outline-offset: var(--focus-offset);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-testid': 'canvas-details', role: 'complementary' },
})
export class CanvasDetails {
  readonly frame = input.required<FrameLayout>();
  readonly slug = input.required<string>();
  readonly decisions = input<readonly DesignBoardDecisionDto[]>([]);
  readonly canOpen = input(false);

  readonly closed = output<void>();
  readonly openShot = output<void>();
  readonly openInteractive = output<void>();
  readonly toggleRounds = output<void>();
}
