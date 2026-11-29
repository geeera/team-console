import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { NoticesStore } from '@console/entities/notice';
import { TranslocoPipe } from '@console/shared/i18n';
import { SrOnlyOnPhone } from '@console/shared/ui';
import { NoticeList } from '@console/widgets/notice-list';

/**
 * `/notices` (#793 slice 5): the account owner's notices, where a notice push leads. Opening the page reads the inbox
 * again, so a tap on a push that arrived while the app was open shows the new notice at once.
 */
@Component({
  selector: 'tc-notices-page',
  imports: [NoticeList, SrOnlyOnPhone, TranslocoPipe],
  template: `
    <div class="tc-page notices">
      <h1 tcSrOnlyOnPhone class="tc-page__title" tabindex="-1">{{ 'notices.title' | transloco }}</h1>
      <tc-notice-list />
    </div>
  `,
  styles: `
    @media (min-width: 900px) {
      .notices {
        max-width: var(--page-max);
        padding-inline: var(--pad-x);
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NoticesPage {
  constructor() {
    void inject(NoticesStore).refresh();
  }
}
