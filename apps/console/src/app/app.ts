import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  type Signal,
  untracked,
} from '@angular/core';
import { Meta } from '@angular/platform-browser';
import { DeploymentStore } from '@console/entities/app-info';
import { AccessSession } from '@console/shared/api';
import { TranslocoPipe } from '@console/shared/i18n';
import { PersistedStateStore } from '@console/shared/persisted-state';
import { DeviceReader, RouteChunkRecovery } from '@console/shared/platform';
import { OpenSheets, StateBlock } from '@console/shared/ui';
import { AppShell, syncDocumentTitle } from '@console/widgets/app-shell';
import { appNameOf } from '@shared/contracts';
import { ReaderChanges } from './reader-change';
import { SessionExpired } from './session-expired';
import { UpdateBanner } from './update-banner';
import { UpdatedNote } from './updated-note';

// `AppUpdates` stays eager, unlike its banner and note: healing a broken service worker cannot wait for a chunk.
@Component({
  imports: [AppShell, SessionExpired, StateBlock, TranslocoPipe, UpdateBanner, UpdatedNote],
  selector: 'tc-root',
  template: `
    <!-- #1517 P2-9: says the new screen's name after a navigation, which a screen reader does not notice itself.
         First in the root: an absolutely placed line at the end would add a pixel of scroll under a short page. -->
    <p class="tc-sr-only" aria-live="polite" data-testid="route-announcement">{{ routeAnnouncement() }}</p>
    @if (session.expired() || handover.isStopped()) {
      <tc-session-expired />
    } @else if (reader.change() !== null) {
      <!-- Another person signed in: nothing of the earlier one is drawn until the page has loaded again. -->
      <main class="tc-app-handover" data-testid="reader-handover">
        <tc-state-block kind="loading" [title]="'ui.loading' | transloco" />
      </main>
    } @else {
      <tc-app-shell />
    }
    @defer (when isFirstScreenSettled()) {
      <tc-update-banner />
      <tc-updated-note />
    }
  `,
  // A block, so the update banner's sticky bottom has the whole page to travel in.
  styles: `
    :host {
      display: block;
    }

    .tc-app-handover {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      place-items: center;
      min-height: 100dvh;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly session = inject(AccessSession);
  protected readonly reader = inject(DeviceReader);
  protected readonly handover = inject(ReaderChanges);
  protected readonly routeAnnouncement: Signal<string>;
  protected readonly isFirstScreenSettled = inject(RouteChunkRecovery).isFirstScreenSettled;

  constructor() {
    const deployment = inject(DeploymentStore);
    const meta = inject(Meta);
    // Not `Sheet`: that would put the sheet frame and the CDK dialog into the initial bundle (#337).
    const sheets = inject(OpenSheets);
    const persisted = inject(PersistedStateStore);
    void deployment.ensureLoaded();
    // Sheets live in the overlay container, not in the shell the swap removes: one left open would sit over the
    // sign-in, modal and focus-trapped, still showing the failure of the call Access redirected (#367).
    effect(() => {
      if (this.session.expired()) {
        untracked(() => {
          sheets.closeAll();
          // The next sign-in may be another person's: what is not written yet goes to storage first.
          persisted.flush();
          this.reader.unconfirm();
        });
      } else if (this.reader.change() !== null) {
        untracked(() => sheets.closeAll());
      }
    });
    // index.html is one static file for every environment (ngsw hashes it), so the window title and the name iOS
    // offers for the Home Screen are set here once the Worker says where we are (#237). Production keeps its own.
    // The window title also names the screen (#1517); the Home Screen keeps the app's name alone.
    const appName = computed(() => {
      const environment = deployment.environment();
      return environment === null ? null : appNameOf(environment);
    });
    this.routeAnnouncement = syncDocumentTitle(appName);
    effect(() => {
      const name = appName();
      if (name !== null) {
        meta.updateTag({ name: 'apple-mobile-web-app-title', content: name });
      }
    });
  }
}
