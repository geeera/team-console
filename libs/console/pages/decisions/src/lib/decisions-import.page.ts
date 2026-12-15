import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ImportDecisions } from '@console/features/import-decisions';
import { TranslocoPipe } from '@console/shared/i18n';

/**
 * `/decisions/import` (#1327 S4): the owner's one-time import of earlier answers from GitHub. A sub-route of
 * «Решения», reached from its banner and empty state, not from the sidebar: it is used once.
 */
@Component({
  selector: 'tc-decisions-import-page',
  imports: [ImportDecisions, TranslocoPipe],
  template: `
    <div class="tc-page decisions-import">
      <h1 class="tc-page__title" tabindex="-1">{{ 'decisions.import.title' | transloco }}</h1>
      <tc-import-decisions />
    </div>
  `,
  styles: `
    @media (min-width: 900px) {
      .decisions-import {
        max-width: var(--page-max);
        padding-inline: var(--pad-x);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DecisionsImportPage {}
