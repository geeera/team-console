import { computed, inject, Injectable, signal } from '@angular/core';
import type {
  AccountMembershipDto,
  PendingEnrolmentDto,
  RunnerDto,
  RunnerListDto,
  RunnerReleaseDto,
} from '@shared/contracts';
import { liveRunnersOf, managedAccountOf, runnersInDisplayOrder } from './runner.model';
import type { RunnerFailure } from './runner-failure';
import { RunnersApi } from './runners.api';

/**
 * What Settings › Runners shows (#464):
 * - `loading` until the accounts and the runners are read;
 * - `forbidden` when the caller owns no account (a member, or no membership) or the Worker said 403/404 for it;
 * - `error` when a read failed (with `failure`), Try again repeats it;
 * - `ready` with the runners (possibly none — the screen's empty state).
 */
export type RunnersStatus = 'idle' | 'loading' | 'ready' | 'forbidden' | 'error';

/** Why the screen is forbidden: a member of an account, or no account at all. */
export type RunnersForbidden = 'member' | 'none';

/**
 * The account's runners as Settings › Runners shows them: read from the Worker, never assumed, in memory only (a
 * runner list says which machines hold the account's work — not something to leave in `localStorage`).
 */
@Injectable({ providedIn: 'root' })
export class RunnersStore {
  private readonly api = inject(RunnersApi);
  private pending: Promise<void> | null = null;

  readonly status = signal<RunnersStatus>('idle');
  readonly forbidden = signal<RunnersForbidden | null>(null);
  readonly failure = signal<RunnerFailure | null>(null);
  readonly account = signal<AccountMembershipDto | null>(null);
  /** Every account the caller belongs to and its role there, for `projectAccountRoleOf` (#848, #759). */
  readonly memberships = signal<readonly AccountMembershipDto[]>([]);
  private readonly list = signal<readonly RunnerDto[]>([]);
  /** Codes that can still enrol a machine (#492), oldest first: the owner can withdraw one. */
  readonly pendingEnrolments = signal<readonly PendingEnrolmentDto[]>([]);
  readonly release = signal<RunnerReleaseDto>({ version: null, minimumVersion: null });
  /** #1552: the account's active pull projects; `undefined` until read, or from an API older than #1552. */
  readonly pullProjects = signal<number | undefined>(undefined);
  /** When the managed account's runners were last read successfully (`Date.now()`); `null` before the first read. */
  readonly readAt = signal<number | null>(null);

  /** The other owned accounts' runners by account id (#847): a project's board reads its own account's, not the first's. */
  private readonly otherAccountRunners = signal<ReadonlyMap<string, readonly RunnerDto[]>>(new Map());

  readonly runners = computed(() => runnersInDisplayOrder(this.list()));
  readonly liveRunners = computed(() => liveRunnersOf(this.list()));
  readonly isEmpty = computed(() => this.status() === 'ready' && this.list().length === 0);

  /**
   * The runners of one owned account, in display order. Without an `accountId` (a project DTO built elsewhere) the
   * managed account's. An account whose runners are not read (not owned, or its read failed) has none.
   */
  runnersOfAccount(accountId: string | undefined): readonly RunnerDto[] {
    if (accountId === undefined || accountId === this.account()?.id) {
      return this.runners();
    }
    return runnersInDisplayOrder(this.otherAccountRunners().get(accountId) ?? []);
  }

  ready(): Promise<void> {
    return this.status() === 'idle' ? this.load() : (this.pending ?? Promise.resolve());
  }

  load(): Promise<void> {
    if (this.pending !== null) {
      return this.pending;
    }
    this.status.set('loading');
    this.pending = (async () => {
      try {
        await this.read();
      } finally {
        this.pending = null;
      }
    })();
    return this.pending;
  }

  /**
   * Reads the managed account's runners again without a loading state (#1552: the help's poll), so every screen keeps
   * what it shows meanwhile. Answers whether the read succeeded; a failed one changes nothing. Before the first
   * successful read it is `load()`.
   */
  async refresh(): Promise<boolean> {
    const account = this.account();
    if (this.status() !== 'ready' || account === null) {
      await this.load();
      return this.status() === 'ready';
    }
    if (this.pending !== null) {
      await this.pending;
      return this.status() === 'ready';
    }
    const read = await this.api.list(account.id);
    if (!read.ok || this.account()?.id !== account.id) {
      return false;
    }
    this.applyList(read.value);
    return true;
  }

  /** A runner the Worker answered after a change (allowed projects, revoke): replaces its row in place. */
  apply(runner: RunnerDto): void {
    this.list.update((runners) => runners.map((row) => (row.id === runner.id ? runner : row)));
    this.otherAccountRunners.update((byAccount) => {
      const next = new Map(byAccount);
      for (const [accountId, runners] of byAccount) {
        next.set(
          accountId,
          runners.map((row) => (row.id === runner.id ? runner : row)),
        );
      }
      return next;
    });
  }

  /** A pending code the Worker withdrew: it leaves the list. */
  dropPendingEnrolment(id: string): void {
    this.pendingEnrolments.update((pending) => pending.filter((row) => row.id !== id));
  }

  private async read(): Promise<void> {
    const accounts = await this.api.accounts();
    if (!accounts.ok) {
      this.fail(accounts.failure);
      return;
    }
    this.memberships.set(accounts.value);
    const managed = managedAccountOf(accounts.value);
    if (managed.kind !== 'owner') {
      this.account.set(null);
      this.list.set([]);
      this.otherAccountRunners.set(new Map());
      this.pendingEnrolments.set([]);
      this.forbidden.set(managed.kind);
      this.status.set('forbidden');
      return;
    }
    this.account.set(managed.account);
    const others = accounts.value.filter(
      (account) => account.role === 'owner' && account.id !== managed.account.id,
    );
    const [read, otherReads] = await Promise.all([
      this.api.list(managed.account.id),
      Promise.all(others.map(async (account) => [account.id, await this.api.list(account.id)] as const)),
    ]);
    // A failed read of a further account leaves it without runners: the board falls back to its generic copy, and the
    // Settings screen (the managed account) is not blocked by it. It is logged so the gap is not silent (#891).
    for (const [id, result] of otherReads) {
      if (!result.ok) {
        console.warn(`runners: could not read the runners of account ${id} (${result.failure.kind})`);
      }
    }
    this.otherAccountRunners.set(
      new Map(otherReads.flatMap(([id, result]) => (result.ok ? [[id, result.value.runners] as const] : []))),
    );
    if (!read.ok) {
      this.fail(read.failure);
      return;
    }
    this.applyList(read.value);
    this.failure.set(null);
    this.forbidden.set(null);
    this.status.set('ready');
  }

  private applyList(list: RunnerListDto): void {
    this.list.set(list.runners);
    this.pendingEnrolments.set(list.pendingEnrolments);
    this.release.set(list.release);
    this.pullProjects.set(list.pullProjects);
    this.readAt.set(Date.now());
  }

  private fail(failure: RunnerFailure): void {
    this.failure.set(failure);
    // A 403 (`account-owner-only`) or a 404 for the account is the same thing to the owner: not theirs to manage.
    if (failure.kind === 'forbidden' || failure.kind === 'not-found') {
      this.list.set([]);
      this.otherAccountRunners.set(new Map());
      this.pendingEnrolments.set([]);
      this.forbidden.set('member');
      this.status.set('forbidden');
      return;
    }
    this.status.set('error');
  }
}
