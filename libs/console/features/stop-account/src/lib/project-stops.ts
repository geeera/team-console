import { inject, Injectable } from '@angular/core';
import { AccountStopsStore, type AccountStopView } from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';

/** Whether the work of a project is stopped with its account (#1559), for the screens that show or start work. */
@Injectable({ providedIn: 'root' })
export class ProjectStops {
  private readonly stops = inject(AccountStopsStore);
  private readonly projects = inject(ProjectsStore);

  of(slug: string): AccountStopView | null {
    return this.stops.stopOf(this.projects.bySlug(slug)?.accountId);
  }

  /** The i18n key of why nothing may start in the project now; `null` when it may. */
  offReasonOf(slug: string): string | null {
    const stop = this.of(slug);
    return stop === null ? null : stop.isOwner ? 'stop.off.owner' : 'stop.off.member';
  }

  /** After a 409 `account-stopped`: the screen did not know yet. */
  refresh(): void {
    void this.stops.refresh();
  }
}
