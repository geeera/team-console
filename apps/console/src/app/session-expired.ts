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
import { Button, StateBlock } from '@console/shared/ui';

/**
 * What the app shows instead of its screens once Cloudflare Access wants a new login (#284): every API call would
 * fail, so the screens' own "something went wrong" states would only mislead. One button, a full-page sign-in.
 * Under «Пульт» (#1182) it is a centred panel on the instrument grid; Paper Desk keeps the plain block. The panel is
 * drawn from the skin's surface tokens, not the Monitor: this screen is eager (once Access has expired, lazy chunks
 * fail to load), and the Monitor would sit in the initial bundle for this one screen (#1260).
 */
@Component({
  selector: 'tc-session-expired',
  imports: [Button, StateBlock, TranslocoPipe],
  template: `
    <main class="tc-session-expired tc-page-grid" data-testid="session-expired">
      <h1 class="tc-sr-only">{{ 'app.session.expiredTitle' | transloco }}</h1>
      <div class="tc-session-expired__panel" data-testid="session-expired-panel">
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

    /* A solid surface over the grid, so the text sits on a colour axe can measure (#146). */
    :host-context([data-skin='pult']) .tc-session-expired__panel {
      padding: var(--space-5) var(--space-6);
      border: var(--border-w) solid var(--border-strong);
      border-radius: var(--r-surface);
      background: var(--surface);
      box-shadow: var(--shadow-2);
    }

    /* --bp-phone-max */
    @media (max-width: 519.98px) {
      :host-context([data-skin='pult']) .tc-session-expired__panel {
        padding: var(--space-4);
      }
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
