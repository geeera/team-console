import { inject, Injectable, signal } from '@angular/core';
import { ProjectCostApi } from '@console/entities/analytics';
import type { ProjectCostDto, ProjectCostQuery } from '@shared/contracts';

export type CostState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | { readonly kind: 'ready'; readonly cost: ProjectCostDto };

/**
 * One task's or sprint's cost (#1562), provided by the widget that shows it. The caller loads it for the account owner
 * alone; `state` is `null` when there is nothing to show (never loaded, or refused).
 */
@Injectable()
export class CostLoader {
  private readonly api = inject(ProjectCostApi);
  private readonly current = signal<CostState | null>(null);
  readonly state = this.current.asReadonly();
  readonly isRetrying = signal(false);

  private asked: { readonly slug: string; readonly query: ProjectCostQuery } | null = null;
  private token = 0;

  /** A failed re-read of the same subject keeps the figures already on screen (offline, a refresh). */
  async load(slug: string, query: ProjectCostQuery): Promise<void> {
    const isSame = JSON.stringify(this.asked) === JSON.stringify({ slug, query });
    this.asked = { slug, query };
    if (!isSame) {
      this.isRetrying.set(false);
      this.current.set({ kind: 'loading' });
    }
    const token = ++this.token;
    const read = await this.api.get(slug, query);
    if (token !== this.token) {
      return;
    }
    if (read.ok) {
      this.current.set({ kind: 'ready', cost: read.value });
    } else if (read.failure === 'forbidden') {
      this.current.set(null);
    } else if (this.current()?.kind !== 'ready') {
      this.current.set({ kind: 'error' });
    }
  }

  /** Asks again after a failure; `true` once the figure is there. */
  async retry(): Promise<boolean> {
    if (this.asked === null || this.isRetrying()) {
      return false;
    }
    this.isRetrying.set(true);
    try {
      await this.load(this.asked.slug, this.asked.query);
    } finally {
      this.isRetrying.set(false);
    }
    return this.current()?.kind === 'ready';
  }

  clear(): void {
    this.asked = null;
    this.token += 1;
    this.isRetrying.set(false);
    this.current.set(null);
  }
}
