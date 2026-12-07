import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { isTeamStatusDto, teamStatusUrl } from '@console/entities/team-run';
import type { TeamStatusDto } from '@shared/contracts';
import { firstValueFrom } from 'rxjs';

/** Settings › Team's one read of the team's state and the month's budget (#737), for the callout and the waiver line. */
@Injectable({ providedIn: 'root' })
export class TeamStatusRead {
  private readonly http = inject(HttpClient);

  /** `null` when it cannot be read — the page works without it. */
  async load(slug: string): Promise<TeamStatusDto | null> {
    try {
      const body: unknown = await firstValueFrom(this.http.get<unknown>(teamStatusUrl(slug)));
      return isTeamStatusDto(body) ? body : null;
    } catch {
      // The callout and the waiver line are extras: the form still works without the month's figures.
      return null;
    }
  }
}
