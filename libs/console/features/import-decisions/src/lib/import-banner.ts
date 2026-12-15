import { ChangeDetectionStrategy, Component, DestroyRef, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@console/shared/i18n';
import { Banner, Button } from '@console/shared/ui';
import { DecisionImportStore } from './import-decisions.store';

/**
 * The owner's one-line import banner on «Решения» (#1327 UX §3.2): while nothing was imported yet, «ещё не перенесены»
 * with «Перенести»; while a run is live, how far it read with «Открыть». Gone for good once every GitHub project's run
 * is done. The page shows it to the owner only.
 */
@Component({
  selector: 'tc-decision-import-banner',
  imports: [Banner, Button, RouterLink, TranslocoPipe],
  template: `
    @if (store.isLive()) {
      <div tc-banner data-testid="import-banner">
        <span tc-banner-text>{{ 'decisions.importRunning' | transloco: { n: store.totals().read } }}</span>
        <span tc-banner-actions>
          <a tc-button size="sm" routerLink="/decisions/import">{{ 'decisions.importOpen' | transloco }}</a>
        </span>
      </div>
    } @else if (store.isPending()) {
      <div tc-banner data-testid="import-banner">
        <span tc-banner-text>{{ 'decisions.importBanner' | transloco }}</span>
        <span tc-banner-actions>
          <a tc-button size="sm" routerLink="/decisions/import">{{
            'decisions.importBannerLink' | transloco
          }}</a>
        </span>
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DecisionImportBanner {
  protected readonly store = inject(DecisionImportStore);

  constructor() {
    this.store.watch(inject(DestroyRef));
  }
}
