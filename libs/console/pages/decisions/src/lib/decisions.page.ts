import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { SrOnlyOnPhone } from '@console/shared/ui';
import { DecisionLog } from '@console/widgets/decision-log';

/**
 * `/decisions` (#1327 S3): the owner's decision log, account-wide. A member reads the owner's scope and design
 * decisions of their projects; the API decides what each caller sees.
 */
@Component({
  selector: 'tc-decisions-page',
  imports: [DecisionLog, SrOnlyOnPhone, TranslocoPipe],
  template: `
    <div class="tc-page tc-page--wide">
      <h1 tcSrOnlyOnPhone class="tc-page__title" tabindex="-1">{{ 'decisions.title' | transloco }}</h1>
      <tc-decision-log />
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DecisionsPage {}
