import { computed, DOCUMENT, inject, Injectable, signal } from '@angular/core';
import { startVisiblePoll } from '@console/shared/utils';
import type { AccountMembershipDto } from '@shared/contracts';
import { AccountStopApi, type AccountStopFailure, type PressedStop } from './account-stop.api';

/** Between returns to the app, which read at once: one small request, so a stop pressed elsewhere is not missed. */
export const ACCOUNT_STOPS_POLL_MS = 5 * 60_000;

/** What the shell's one row is: the control, the way to the stop page, or nothing. */
export type AccountStopEntry = 'stop' | 'stopped' | null;

/** `failed`: the account's work goes on; `unknown`: nobody could say whether it does. */
export type StopFailure = 'failed' | 'unknown';

export interface AccountStopView {
  readonly stoppedAt: string;
  /** The reader owns the account and can resume it. */
  readonly isOwner: boolean;
}

export type AccountStopsStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Which of the caller's accounts are stopped (#1559), for the shell's row and the stop page. Read from
 * `GET /accounts`; a stop or a resume made here is applied at once. In memory only.
 */
@Injectable({ providedIn: 'root' })
export class AccountStopsStore {
  private readonly api = inject(AccountStopApi);
  private readonly document = inject(DOCUMENT);
  private reading: Promise<void> | null = null;
  /** Counts the changes made here, so a read that started before one never undoes it. */
  private changes = 0;

  readonly status = signal<AccountStopsStatus>('idle');
  readonly failure = signal<AccountStopFailure | null>(null);
  readonly memberships = signal<readonly AccountMembershipDto[]>([]);
  readonly isOffered = signal(false);
  /** The stops pressed in this tab, by account: how each was answered. */
  readonly pressed = signal<ReadonlyMap<string, PressedStop>>(new Map());
  /** Accounts not known to be stopped after a press that stopped another one. */
  readonly stopFailures = signal<ReadonlyMap<string, StopFailure>>(new Map());

  readonly owned = computed(() => this.memberships().filter((account) => account.role === 'owner'));
  readonly hasStopped = computed(() => this.memberships().some(isStopped));
  readonly entry = computed((): AccountStopEntry => {
    const owned = this.owned();
    if (owned.some((account) => isStopped(account))) {
      return 'stopped';
    }
    return owned.length > 0 && this.isOffered() ? 'stop' : null;
  });
  /** Since when the work is stopped: the earliest open stop of the owned accounts. */
  readonly stoppedAt = computed(
    () =>
      this.owned()
        .flatMap(({ stoppedAt }) => (stoppedAt === null || stoppedAt === undefined ? [] : [stoppedAt]))
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null,
  );

  /** The stop of one account as this reader sees it; `null` while it works and for an account that is not theirs. */
  stopOf(accountId: string | null | undefined): AccountStopView | null {
    const account = this.memberships().find(({ id }) => id === accountId);
    const stoppedAt = account?.stoppedAt ?? null;
    return account === undefined || stoppedAt === null
      ? null
      : { stoppedAt, isOwner: account.role === 'owner' };
  }

  /** Keeps the state current for the shell; returns the stop. */
  start(): () => void {
    const poll = startVisiblePoll(
      this.document,
      () => this.refresh(),
      (visibility) => (visibility === 'visible' ? ACCOUNT_STOPS_POLL_MS : null),
      { wakeOnOnline: true, runAtStart: true },
    );
    return () => poll.stop();
  }

  ready(): Promise<void> {
    return this.status() === 'ready' ? Promise.resolve() : this.refresh();
  }

  /** Concurrent calls share one read. A failed one keeps what was read before. */
  refresh(): Promise<void> {
    this.reading ??= this.read().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  applyStop(accountId: string, stop: PressedStop): void {
    this.pressed.update((pressed) => new Map(pressed).set(accountId, stop));
    this.setStopFailure(accountId, null);
    this.applyStoppedAt(accountId, stop.stoppedAt);
  }

  /** What a read of the stop itself said, which is newer than the list. */
  applyStoppedAt(accountId: string, stoppedAt: string | null): void {
    const current = this.memberships().find((account) => account.id === accountId);
    if (current === undefined || (current.stoppedAt ?? null) === stoppedAt) {
      return;
    }
    this.changes += 1;
    this.memberships.update((accounts) =>
      accounts.map((account) => (account.id === accountId ? { ...account, stoppedAt } : account)),
    );
  }

  setStopFailure(accountId: string, failure: StopFailure | null): void {
    this.stopFailures.update((failures) => {
      const next = new Map(failures);
      if (failure === null) {
        next.delete(accountId);
      } else {
        next.set(accountId, failure);
      }
      return next;
    });
  }

  private async read(): Promise<void> {
    if (this.status() !== 'ready') {
      this.status.set('loading');
    }
    const before = this.changes;
    const result = await this.api.accounts();
    if (!result.ok) {
      this.failure.set(result.failure);
      if (this.status() !== 'ready') {
        this.status.set('error');
      }
      return;
    }
    this.failure.set(null);
    this.isOffered.set(result.value.isStopOffered === true);
    if (before === this.changes) {
      this.memberships.set(result.value.accounts);
    }
    this.status.set('ready');
  }
}

export function isStopped(account: Pick<AccountMembershipDto, 'stoppedAt'>): boolean {
  return (account.stoppedAt ?? null) !== null;
}
