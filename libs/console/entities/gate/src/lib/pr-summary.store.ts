import { Injectable, inject, signal } from '@angular/core';
import { GateApi } from './gate.api';
import { ownerSummaryStateOf, type OwnerSummaryState } from './owner-summary';

/**
 * The PR author's words for the owner on one PR page (#1556 slice 2), provided per view beside `PrGateStore` and
 * independent of it: a failed summary read never touches the readiness card, nor the other way round. It reads on
 * `watch` and on `refresh` (the owner's «Обновить», «Повторить») only, never on the CI poll: each read asks GitHub live.
 * Only the newest read started may land (a ticket), so an older answer or one of another PR never replaces it.
 */
@Injectable()
export class PrSummaryStore {
  private readonly api = inject(GateApi);
  private ticket = 0;
  private target: { readonly slug: string; readonly number: number } | null = null;

  /**
   * What the block shows; `null` hides it, for an API that predates the read (404 on its path), so an older Worker
   * never breaks the page.
   */
  readonly state = signal<OwnerSummaryState | null>({ kind: 'loading' });
  /** A «Повторить» after a failed read is on its way. */
  readonly retrying = signal(false);

  /** Reads the PR's summary now; the returned function drops whatever is still on its way. */
  watch(slug: string, number: number): () => void {
    const target = { slug, number };
    this.target = target;
    this.state.set({ kind: 'loading' });
    this.retrying.set(false);
    void this.read();
    return () => {
      // A newer watch keeps its own reads.
      if (this.target === target) {
        this.target = null;
        this.ticket += 1;
      }
    };
  }

  /** Reads again, keeping what is shown until the answer lands. */
  async refresh(): Promise<void> {
    await this.read();
  }

  /** The block's «Повторить»: that read alone. `true` once its answer is shown. */
  async retry(): Promise<boolean> {
    if (this.retrying()) {
      return false;
    }
    this.retrying.set(true);
    return this.read();
  }

  /** `true` once its answer is shown, `false` when a newer read or another PR took over. */
  private async read(): Promise<boolean> {
    const target = this.target;
    if (target === null) {
      return false;
    }
    const ticket = ++this.ticket;
    const result = await this.api.pullRequestSummary(target.slug, target.number);
    if (ticket !== this.ticket) {
      return false;
    }
    if (result.ok) {
      this.state.set(ownerSummaryStateOf(result.value));
    } else {
      this.state.set(result.failure.kind === 'not-found' ? null : { kind: 'failed' });
    }
    this.retrying.set(false);
    return true;
  }
}
