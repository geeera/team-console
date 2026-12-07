import { computed, inject, Injectable, signal, type Signal } from '@angular/core';
import type { DesignRevisionDto, DesignRevisionInput } from '@shared/contracts';
import {
  DesignRevisionsApi,
  type DesignRevisionFailure,
  type DesignRevisionResult,
} from './design-revisions.api';

export type DesignRevisionsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly revisions: readonly DesignRevisionDto[] }
  | { readonly kind: 'failed'; readonly failure: DesignRevisionFailure };

/**
 * The revisions of the issue being edited (#1171): one issue at a time, read when Правка opens, replaced by what the
 * Worker answers to a send or a withdrawal. `latest` is the newest revision, which decides the editor's state (L6–L8).
 */
@Injectable({ providedIn: 'root' })
export class DesignRevisionsStore {
  private readonly api = inject(DesignRevisionsApi);
  private key: string | null = null;
  private readonly current = signal<DesignRevisionsState>({ kind: 'loading' });

  readonly state: Signal<DesignRevisionsState> = this.current.asReadonly();
  readonly latest = computed(() => {
    const state = this.current();
    return state.kind === 'ready' ? (state.revisions[0] ?? null) : null;
  });
  /** A send or a withdrawal is on its way: the editor's buttons wait. */
  readonly isBusy = signal(false);

  async load(slug: string, issue: number): Promise<void> {
    const key = `${slug}#${String(issue)}`;
    if (this.key !== key) {
      this.key = key;
      this.current.set({ kind: 'loading' });
    }
    const read = await this.api.list(slug, issue);
    if (this.key !== key) return; // Another issue took over meanwhile.
    this.current.set(
      read.ok ? { kind: 'ready', revisions: read.value } : { kind: 'failed', failure: read.failure },
    );
  }

  async send(
    slug: string,
    issue: number,
    input: DesignRevisionInput,
  ): Promise<DesignRevisionResult<DesignRevisionDto>> {
    return this.write(slug, issue, () => this.api.send(slug, issue, input));
  }

  async withdraw(slug: string, issue: number, id: string): Promise<DesignRevisionResult<DesignRevisionDto>> {
    return this.write(slug, issue, () => this.api.withdraw(slug, issue, id));
  }

  private async write(
    slug: string,
    issue: number,
    call: () => Promise<DesignRevisionResult<DesignRevisionDto>>,
  ): Promise<DesignRevisionResult<DesignRevisionDto>> {
    const key = `${slug}#${String(issue)}`;
    this.isBusy.set(true);
    try {
      const result = await call();
      if (result.ok && this.key === key) {
        const state = this.current();
        const others =
          state.kind === 'ready' ? state.revisions.filter((item) => item.id !== result.value.id) : [];
        this.current.set({ kind: 'ready', revisions: [result.value, ...others] });
      } else if (!result.ok && (result.failure.kind === 'open' || result.failure.kind === 'closed')) {
        // The list on screen is behind what the Worker knows: read it again.
        await this.load(slug, issue);
      }
      return result;
    } finally {
      this.isBusy.set(false);
    }
  }
}
