import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  inject,
  Injector,
  untracked,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { AccountStopsStore } from '@console/entities/account-stop';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, StateBlock } from '@console/shared/ui';
import { StopPanel } from '@console/widgets/stop-panel';

/**
 * `/stop` (#1559): what a stop did and the only way to resume, one section per account the caller owns. A member gets
 * the forbidden block; the Worker answers 403 anyway. Lazy, via `loadComponent`.
 */
@Component({
  selector: 'tc-stop-page',
  imports: [Button, StateBlock, StopPanel, TranslocoPipe],
  template: `
    <div class="tc-page page">
      @if (stops.status() === 'ready') {
        @if (stops.owned().length > 1) {
          <h1 #title class="tc-page__title" tabindex="-1">{{ 'stop.title' | transloco }}</h1>
        }
        @for (account of stops.owned(); track account.id) {
          <tc-stop-panel [account]="account" [named]="stops.owned().length > 1" />
        } @empty {
          <tc-state-block
            kind="empty"
            icon="lock"
            data-testid="stop-forbidden"
            [title]="'stop.page.forbidden' | transloco"
          />
        }
      } @else if (stops.status() === 'error') {
        <tc-state-block
          kind="error"
          data-testid="stop-accounts-error"
          [title]="'stop.page.error' | transloco"
        >
          <button tc-button tc-state-action type="button" (click)="retry()">
            {{ 'ui.error.retry' | transloco }}
          </button>
        </tc-state-block>
      } @else {
        <tc-state-block kind="loading" [title]="'stop.page.loading' | transloco" />
      }
    </div>
  `,
  styles: `
    .tc-page__title:focus {
      outline: none;
    }

    .page {
      display: flex;
      flex-direction: column;
      gap: var(--space-8);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StopPage {
  protected readonly stops = inject(AccountStopsStore);
  private readonly injector = inject(Injector);
  private readonly title = viewChild<ElementRef<HTMLElement>>('title');
  private readonly panel = viewChild(StopPanel);
  /** Set by the press that led here; a page opened by its address keeps focus where the browser put it. */
  private wantsFocus = inject(Router).currentNavigation()?.extras.state?.['focusHeading'] === true;

  constructor() {
    void this.stops.ready();
    effect(() => {
      const panel = this.panel();
      if (panel !== undefined && this.wantsFocus) {
        this.wantsFocus = false;
        untracked(() => this.focusHeading(panel));
      }
    });
  }

  /** Of several accounts the page's own title: it stands above every section. */
  private focusHeading(panel: StopPanel): void {
    const title = this.title();
    if (title === undefined) {
      panel.focusHeading();
      return;
    }
    afterNextRender(() => title.nativeElement.focus(), { injector: this.injector });
  }

  protected retry(): void {
    void this.stops.refresh();
  }
}
