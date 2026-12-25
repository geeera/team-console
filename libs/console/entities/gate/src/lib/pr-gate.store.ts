import { DOCUMENT } from '@angular/common';
import { computed, inject, Injectable, signal } from '@angular/core';
import { startVisiblePoll, type VisiblePoll } from '@console/shared/utils';
import type { PullRequestDto, VerdictListDto } from '@shared/contracts';
import { GateApi } from './gate.api';
import type { GateFailure, GateResult } from './gate-failure';
import type { GateAnswer } from './gate.model';
import { readinessOf, type Readiness } from './readiness.model';

export type PrLoaded<T> =
  { readonly state: 'ok'; readonly value: T } | { readonly state: 'failed'; readonly failure: GateFailure };

export interface PrGateView {
  readonly pr: PrLoaded<PullRequestDto>;
  readonly gate: PrLoaded<GateAnswer>;
  readonly verdicts: PrLoaded<VerdictListDto>;
}

/** UX spec flow 2 (#1556): while CI runs the page re-reads this often while visible, for at most `CI_POLL_MAX_MS`. */
export const CI_POLL_MS = 60_000;
export const CI_POLL_MAX_MS = 20 * 60_000;

/**
 * One pull request's three reads for its page (#1106, #1556): the PR, the gate and the verdicts, provided per view.
 * Every read, the first, the CI poll and the owner's «Обновить»/«Повторить», goes through one `VisiblePoll`, and only
 * the newest one started may land (a ticket, as `GoalStore` does): a cached poll answer that arrives after the
 * owner's fresh one, a failed older read, or a read of the PR before a navigation is dropped. A click always reads
 * with `?fresh=1`: when it joins a poll already under way, that poll's answer is dropped and a fresh read follows.
 */
@Injectable()
export class PrGateStore {
  private readonly api = inject(GateApi);
  private readonly document = inject(DOCUMENT);
  private poll: VisiblePoll | null = null;
  private ticket = 0;
  /** The next read goes past the Worker's cache. */
  private wantsFresh = false;
  /** When the current CI wait began (`Date.now()`); `null` while CI is not running. */
  private ciSince: number | null = null;
  private target: { readonly slug: string; readonly number: number } | null = null;
  /** The ticket of the read whose answer was taken last (shown, or kept on a failed poll). */
  private lastShownTicket = 0;

  /** `null` until the first answer of the PR being watched. */
  readonly view = signal<PrGateView | null>(null);
  /** «Обновить» or «Повторить» is on its way; the view keeps what it shows meanwhile. */
  readonly refreshing = signal<'refresh' | 'retry' | null>(null);
  /** The automatic re-reads while CI runs have stopped (20 min): the owner refreshes by hand. */
  readonly autoRefreshOver = signal(false);

  /** `null` until the first answer; a failed or malformed gate read is `unchecked`, never ready. */
  readonly readiness = computed((): Readiness | null => {
    const view = this.view();
    if (view === null || view.pr.state === 'failed') {
      return null;
    }
    return readinessOf(view.gate.state === 'ok' ? view.gate.value : null, view.pr.value.state);
  });

  /** Reads the PR now and follows its CI until the returned function is called or another PR is watched. */
  watch(slug: string, number: number): () => void {
    this.poll?.stop();
    this.ticket += 1;
    this.target = { slug, number };
    this.wantsFresh = false;
    this.ciSince = null;
    this.view.set(null);
    this.refreshing.set(null);
    this.autoRefreshOver.set(false);
    const poll = startVisiblePoll(
      this.document,
      async () => this.read(),
      (visibility) => (visibility === 'visible' && this.isFollowingCi() ? CI_POLL_MS : null),
      { runAtStart: true },
    );
    this.poll = poll;
    return () => {
      poll.stop();
      if (this.poll === poll) {
        this.poll = null;
        this.target = null;
      }
      this.ticket += 1;
    };
  }

  /**
   * One fresh read now. Resolves `true` once its answer is shown, `false` when a later read or another PR took over.
   * A second click while one is on its way starts a newer read, which is the one shown.
   */
  async refresh(kind: 'refresh' | 'retry'): Promise<boolean> {
    const poll = this.poll;
    if (poll === null) {
      return false;
    }
    // Whatever is on its way now is older than this click: drop its answer.
    this.ticket += 1;
    this.wantsFresh = true;
    this.refreshing.set(kind);
    await poll.runNow();
    // The run joined was started before the click (a cached poll): read again, past the cache.
    if (this.wantsFresh && this.poll === poll) {
      await poll.runNow();
    }
    const isShown = this.poll === poll && this.lastShownTicket === this.ticket;
    if (isShown) {
      this.refreshing.set(null);
    }
    return isShown;
  }

  private async read(): Promise<void> {
    const target = this.target;
    if (target === null) {
      return;
    }
    const fresh = this.wantsFresh;
    this.wantsFresh = false;
    const ticket = ++this.ticket;
    const isPoll = !fresh && this.view() !== null;
    const [pr, gate, verdicts] = await Promise.all([
      this.api.pullRequest(target.slug, target.number, fresh),
      this.api.gate(target.slug, target.number, fresh),
      this.api.verdicts(target.slug, target.number),
    ]);
    if (ticket !== this.ticket) {
      return;
    }
    const view: PrGateView = { pr: loadedOf(pr), gate: loadedOf(gate), verdicts: loadedOf(verdicts) };
    // A polled read that failed keeps the last answer: a blip must not turn the card into «Не удалось проверить».
    if (isPoll && (view.pr.state !== 'ok' || view.gate.state !== 'ok')) {
      this.lastShownTicket = ticket;
      return;
    }
    if (fresh) {
      // A hand refresh starts the CI wait over.
      this.ciSince = null;
      this.autoRefreshOver.set(false);
    }
    this.view.set(view);
    this.lastShownTicket = ticket;
    this.ciSince = this.readiness()?.kind === 'ci-running' ? (this.ciSince ?? Date.now()) : null;
  }

  private isFollowingCi(): boolean {
    if (this.ciSince === null) {
      return false;
    }
    if (Date.now() - this.ciSince >= CI_POLL_MAX_MS) {
      this.autoRefreshOver.set(true);
      return false;
    }
    return true;
  }
}

function loadedOf<T>(result: GateResult<T>): PrLoaded<T> {
  return result.ok ? { state: 'ok', value: result.value } : { state: 'failed', failure: result.failure };
}
