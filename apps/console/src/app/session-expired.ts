import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  viewChild,
} from '@angular/core';
import { AccessSession } from '@console/shared/api';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Monitor, StateBlock } from '@console/shared/ui';

/**
 * What the app shows instead of its screens once Cloudflare Access wants a new login (#284): every API call would
 * fail, so the screens' own "something went wrong" states would only mislead. One button, a full-page sign-in.
 * Under «Пульт» (#1182) it is a centred monitor panel on the instrument grid; Paper Desk keeps the plain block.
 */
@Component({
  selector: 'tc-session-expired',
  imports: [Button, Monitor, StateBlock, TranslocoPipe],
  template: `
    <main class="tc-session-expired tc-page-grid" data-testid="session-expired">
      <h1 class="tc-sr-only">{{ 'app.session.expiredTitle' | transloco }}</h1>
      <div tc-monitor paper="plain" class="tc-session-expired__panel">
        <tc-state-block
          kind="error"
          [title]="'app.session.expiredTitle' | transloco"
          [description]="'app.session.expiredHint' | transloco"
        >
          <button
            tc-button
            tc-state-action
            type="button"
            variant="primary"
            data-testid="session-sign-in"
            #signIn
            (click)="session.signIn()"
          >
            {{ 'app.session.signIn' | transloco }}
          </button>
        </tc-state-block>
      </div>
    </main>
  `,
  styles: `
    .tc-session-expired {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      place-items: center;
      min-height: 100dvh;
      padding: var(--space-4);
    }

    .tc-session-expired__panel {
      max-inline-size: 100%;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SessionExpired {
  protected readonly session = inject(AccessSession);
  private readonly signInButton = viewChild.required('signIn', { read: ElementRef<HTMLButtonElement> });

  constructor() {
    // The screens and any sheet the owner was in are gone, so focus would fall to the body (#367): the one way
    // forward takes it. The h1 and the alert give the screen reader the title.
    afterNextRender(() => this.signInButton().nativeElement.focus());
  }
}
