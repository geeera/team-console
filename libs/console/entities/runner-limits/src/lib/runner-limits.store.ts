import { DestroyRef, DOCUMENT, inject, Injectable, signal } from '@angular/core';
import { IDLE_POLL_MS, startVisiblePoll, type VisiblePoll } from '@console/shared/utils';
import type { AccountLimitPolicyDto, AccountLimitsDto, LimitPolicyDto } from '@shared/contracts';
import { RunnerLimitsApi, type LimitPolicySaveResult, type LimitsReadFailure } from './runner-limits.api';

export type LimitsStatus = 'idle' | 'loading' | 'ready' | 'forbidden' | 'error';

/** A refresh that failed while numbers are shown: they stay, with a banner naming why (UX §10). */
export type LimitsRefreshFailure = Exclude<LimitsReadFailure, 'forbidden'>;

const DEFAULT_RETRY_AFTER_SECONDS = 60;

/**
 * «Лимиты» of one account (#1326 S2), provided per page. The first read sets the page state; a later failed read keeps
 * the numbers and says why (`refreshFailure`), a 429 holds the poll until its `Retry-After`. While the page is open it
 * reads once a minute when visible, at once when it is shown again or the network comes back.
 */
@Injectable()
export class RunnerLimitsStore {
  private readonly api = inject(RunnerLimitsApi);
  private readonly document = inject(DOCUMENT);

  readonly accountId = signal<string | null>(null);
  readonly status = signal<LimitsStatus>('idle');
  readonly data = signal<AccountLimitsDto | null>(null);
  readonly readAt = signal<Date | null>(null);
  readonly refreshFailure = signal<LimitsRefreshFailure | null>(null);
  /** A 429's next read, as an instant; `null` when not held. */
  readonly retryAt = signal<Date | null>(null);
  readonly isRefreshing = signal(false);

  private poll: VisiblePoll | null = null;
  /** What «Повторить» runs when the account itself could not be resolved (no poll yet). */
  private retryResolve: (() => Promise<void>) | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** Reads `accountId` now and keeps it fresh until the page goes. */
  async start(accountId: string): Promise<void> {
    this.stop();
    this.accountId.set(accountId);
    this.status.set('loading');
    this.data.set(null);
    const poll = startVisiblePoll(
      this.document,
      () => this.read(),
      (visibility) => (visibility === 'visible' ? IDLE_POLL_MS : null),
      { wakeOnOnline: true },
    );
    this.poll = poll;
    await poll.runNow();
  }

  /** The caller owns no account (a member, or nobody's): the page shows the forbidden block without a read. */
  markForbidden(): void {
    this.stop();
    this.accountId.set(null);
    this.data.set(null);
    this.status.set('forbidden');
  }

  /** The page could not tell which account to read (its accounts read failed): «Повторить» runs `retry`. */
  markFailed(retry: () => Promise<void>): void {
    this.stop();
    this.retryResolve = retry;
    this.status.set('error');
  }

  /** «Обновить» and «Повторить». */
  async refresh(): Promise<void> {
    if (this.poll === null) {
      const retry = this.retryResolve;
      this.retryResolve = null;
      if (retry !== null) {
        this.status.set('loading');
        await retry();
      }
      return;
    }
    if (this.status() !== 'ready') {
      this.status.set('loading');
    }
    await this.poll.runNow();
  }

  stop(): void {
    this.poll?.stop();
    this.poll = null;
  }

  /** The policy a save answered: the page shows it without waiting for the next read. */
  applyPolicy(policy: AccountLimitPolicyDto): void {
    this.data.update((data) => (data === null ? data : { ...data, policy }));
  }

  async savePolicy(policy: LimitPolicyDto | null, revision: number): Promise<LimitPolicySaveResult> {
    const accountId = this.accountId();
    if (accountId === null) {
      return { ok: false, failure: 'error' };
    }
    const result = await this.api.savePolicy(accountId, { policy, revision });
    if (result.ok) {
      this.applyPolicy(result.value);
      // The caps follow the new rule: read them again rather than guess them here.
      void this.poll?.runNow();
    }
    return result;
  }

  private async read(): Promise<void> {
    const accountId = this.accountId();
    if (accountId === null) {
      return;
    }
    this.isRefreshing.set(true);
    const result = await this.api.get(accountId);
    this.isRefreshing.set(false);
    if (accountId !== this.accountId()) {
      return;
    }
    if (result.ok) {
      this.data.set(result.value);
      this.readAt.set(new Date());
      this.refreshFailure.set(null);
      this.retryAt.set(null);
      this.status.set('ready');
      return;
    }
    if (result.failure === 'forbidden') {
      this.stop();
      this.data.set(null);
      this.status.set('forbidden');
      return;
    }
    if (result.failure === 'rate-limited') {
      const at = new Date(Date.now() + (result.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS) * 1000);
      this.retryAt.set(at);
      this.poll?.holdUntil(at.getTime());
    }
    this.refreshFailure.set(result.failure);
    if (this.data() === null) {
      this.status.set('error');
    }
  }
}
