import { HttpErrorResponse } from '@angular/common/http';
import { ErrorHandler, inject, Injectable, signal } from '@angular/core';
import type { DecisionLogEpicsDto } from '@shared/contracts';
import { DecisionLogApi } from './decision-log.api';

/**
 * The epic filter's facets (#1445): read once per visit over every project, and once more for a chosen project when
 * the first answer was cut at the API's cap (#1482), so that project's own list is whole. Provided by the screen, so
 * each visit reads anew. A failed read leaves the choices the loaded entries name; it is asked again the next time the
 * same project is chosen. An answer of the wrong shape is a defect and goes to the ErrorHandler.
 */
@Injectable()
export class EpicFacets {
  private readonly api = inject(DecisionLogApi);
  private readonly errorHandler = inject(ErrorHandler);
  private readonly all = signal<DecisionLogEpicsDto | null>(null);
  private readonly byProject = signal<ReadonlyMap<string, DecisionLogEpicsDto>>(new Map());
  private readonly asked = new Set<string>();

  /** What is known for `project` (`null`: every project); `null` until an answer. */
  of(project: string | null): DecisionLogEpicsDto | null {
    return (project === null ? undefined : this.byProject().get(project)) ?? this.all();
  }

  /** Whether the list for `project` may leave epics out. */
  isTruncated(project: string | null): boolean {
    return this.of(project)?.truncated ?? false;
  }

  async load(): Promise<void> {
    const facets = await this.read(null);
    if (facets !== null) {
      this.all.set(facets);
    }
  }

  /** Completes `project`'s list when the account-wide answer was cut. */
  async complete(project: string): Promise<void> {
    if (!this.isTruncated(project) || this.asked.has(project)) {
      return;
    }
    this.asked.add(project);
    const facets = await this.read(project);
    if (facets === null) {
      this.asked.delete(project);
      return;
    }
    this.byProject.update((known) => new Map(known).set(project, facets));
  }

  private async read(project: string | null): Promise<DecisionLogEpicsDto | null> {
    try {
      return await this.api.epics(project);
    } catch (error: unknown) {
      if (!(error instanceof HttpErrorResponse)) {
        this.errorHandler.handleError(error);
      }
      return null;
    }
  }
}
