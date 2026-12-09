import { ChangeDetectionStrategy, Component, effect, inject, untracked } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';
import { DeploymentStore } from '@console/entities/app-info';
import { AccessSession } from '@console/shared/api';
import { OpenSheets } from '@console/shared/ui';
import { AppShell } from '@console/widgets/app-shell';
import { appNameOf } from '@shared/contracts';
import { SessionExpired } from './session-expired';
import { UpdateBanner } from './update-banner';
import { UpdatedNote } from './updated-note';

// The update banner and note show on few launches: they load once the page is idle, out of the initial bundle (#1213).
// `AppUpdates` itself stays eager, since healing a broken service worker cannot wait for a chunk.
@Component({
  imports: [AppShell, SessionExpired, UpdateBanner, UpdatedNote],
  selector: 'tc-root',
  template: `
    @if (session.expired()) {
      <tc-session-expired />
    } @else {
      <tc-app-shell />
    }
    @defer (on idle) {
      <tc-update-banner />
      <tc-updated-note />
    }
  `,
  // A block, so the update banner's sticky bottom has the whole page to travel in.
  styles: `
    :host {
      display: block;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly session = inject(AccessSession);

  constructor() {
    const deployment = inject(DeploymentStore);
    const title = inject(Title);
    const meta = inject(Meta);
    // Not `Sheet`: that would put the sheet frame and the CDK dialog into the initial bundle (#337).
    const sheets = inject(OpenSheets);
    void deployment.ensureLoaded();
    // Sheets live in the overlay container, not in the shell the swap removes: one left open would sit over the
    // sign-in, modal and focus-trapped, still showing the failure of the call Access redirected (#367).
    effect(() => {
      if (this.session.expired()) {
        untracked(() => sheets.closeAll());
      }
    });
    // index.html is one static file for every environment (ngsw hashes it), so the window title and the name iOS
    // offers for the Home Screen are set here once the Worker says where we are (#237). Production keeps its own.
    effect(() => {
      const environment = deployment.environment();
      if (environment === null) {
        return;
      }
      const name = appNameOf(environment);
      title.setTitle(name);
      meta.updateTag({ name: 'apple-mobile-web-app-title', content: name });
    });
  }
}
