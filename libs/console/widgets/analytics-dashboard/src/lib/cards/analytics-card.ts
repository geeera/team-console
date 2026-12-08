import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Button, Icon } from '@console/shared/ui';

export type CardHue = 'ship' | 'plan' | 'check' | 'build';

/**
 * A section of the analytics page (#783): a night panel with its title, its family hue on the top edge and the
 * «Таблицей» toggle that swaps every chart inside for its table twin. A section's own tools («По проектам») go in
 * the head beside it, marked `data-card-tool`.
 */
@Component({
  selector: 'tc-analytics-card',
  imports: [Button, Icon],
  template: `
    <section class="card" [class]="'card--' + hue()" [attr.aria-labelledby]="headingId()">
      <header class="card__head">
        <h2 class="card__title" [id]="headingId()">{{ heading() }}</h2>
        <div class="card__tools">
          <ng-content select="[data-card-tool]" />
          @if (tableLabel(); as label) {
            <button
              tc-button
              variant="quiet"
              size="sm"
              type="button"
              [attr.aria-pressed]="isTable()"
              (click)="tableToggled.emit()"
            >
              <tc-icon name="grid" size="sm" />{{ label }}
            </button>
          }
        </div>
      </header>
      <ng-content />
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-inline-size: 0;
    }

    .card {
      --card-hue: var(--night-border-strong);
      position: relative;
      display: flex;
      flex-direction: column;
      gap: var(--space-5);
      min-inline-size: 0;
      padding: var(--space-5) var(--space-6) var(--space-6);
      border: var(--border-w) solid var(--night-border-strong);
      border-radius: var(--r-surface);
      background: var(--night-surface);
      box-shadow: var(--shadow-2);
    }

    .card::before {
      content: '';
      position: absolute;
      inset-inline: var(--space-6);
      inset-block-start: calc(var(--border-w) * -1);
      block-size: var(--border-w-strong);
      border-radius: var(--r-pill);
      background: var(--card-hue);
      box-shadow: 0 0 var(--space-3) var(--card-hue);
    }

    .card--ship {
      --card-hue: var(--night-ship);
    }

    .card--plan {
      --card-hue: var(--night-plan);
    }

    .card--check {
      --card-hue: var(--night-check);
    }

    .card--build {
      --card-hue: var(--night-build);
    }

    .card__head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-2);
    }

    .card__tools {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-1);
    }

    .card__title {
      margin: 0;
      font-family: var(--font-display);
      font-size: var(--fs-xl);
      font-weight: var(--fw-display);
    }

    [aria-pressed='true'] {
      background: var(--accent-soft);
      color: var(--accent-text);
    }

    @media (max-width: 519.98px) {
      .card {
        gap: var(--space-4);
        padding: var(--space-4);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AnalyticsCard {
  readonly heading = input.required<string>();
  readonly headingId = input.required<string>();
  readonly hue = input<CardHue>('ship');
  /** The toggle's words; `null` hides it (a section with nothing to tabulate). */
  readonly tableLabel = input<string | null>(null);
  readonly isTable = input(false);
  readonly tableToggled = output();
}
