import { inject, Injectable } from '@angular/core';
import {
  RunnersApi,
  runnerFailureKeyOf,
  type RunnerFailureKind,
  type RunnerProjectOption,
} from '@console/entities/runner';
import { TranslocoService } from '@console/shared/i18n';
import { ConfirmFailure, Sheet } from '@console/shared/ui';
import {
  isRunnerScopeFixed,
  type PendingEnrolmentDto,
  type RunnerDto,
  type RunnerLastCheckDto,
} from '@shared/contracts';
import { firstValueFrom } from 'rxjs';
import { RunnerCheckDialog, type RunnerCheckData } from './runner-check-dialog';
import { RunnerProjectsDialog, type RunnerProjectsData } from './runner-projects-dialog';

export interface ManagedRunnerTarget {
  readonly accountId: string;
  readonly runner: RunnerDto;
  /** #1552: why the runner help opened this dialog, shown above it; already translated. */
  readonly lead?: string;
}

/** How a revoke ended: the runner as the Worker answered it, or why it was not revoked. */
export type RevokeOutcome =
  | { readonly kind: 'revoked'; readonly runner: RunnerDto }
  /** Someone revoked it meanwhile (409 `runner-revoked`): the list is stale and should be read again. */
  | { readonly kind: 'stale' }
  | { readonly kind: 'cancelled' };

export type ClearSuspectOutcome =
  | { readonly kind: 'cleared'; readonly runner: RunnerDto }
  /** The mark was cleared, the runner revoked or gone meanwhile: the list should be read again. */
  | { readonly kind: 'stale' }
  | { readonly kind: 'cancelled' };

export type ClaimEnrollerOutcome =
  | { readonly kind: 'claimed'; readonly runner: RunnerDto }
  /** Recorded, revoked, gone or a second owner meanwhile: the list should be read again. */
  | { readonly kind: 'stale' }
  | { readonly kind: 'cancelled' };

export type WithdrawOutcome =
  | { readonly kind: 'withdrawn' }
  /** The code was used, expired or withdrawn meanwhile: the list should be read again. */
  | { readonly kind: 'stale' }
  | { readonly kind: 'cancelled' };

const STALE_KINDS: readonly RunnerFailureKind[] = ['not-suspect', 'revoked', 'not-found'];
/** A second owner joined meanwhile (403) reads as stale too: the list then shows the runner as unrecorded. */
const CLAIM_STALE_KINDS: readonly RunnerFailureKind[] = ['enroller-set', 'revoked', 'not-found', 'forbidden'];

/**
 * A runner's own actions on Settings › Runners (#464): which projects it may serve, clearing its suspect mark and
 * withdrawing a pending enrolment code (#492), claiming it as its enroller (#827), checking it (#1062), and revoke.
 * Revoking is final (threat model C4: a revoked key is never trusted again) and cancels the jobs it holds, so it asks
 * first with a danger confirmation; a refusal keeps the dialog open with the reason and Try again.
 */
@Injectable({ providedIn: 'root' })
export class ManageRunner {
  private readonly api = inject(RunnersApi);
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);

  /**
   * The runner after the change, or `null` when the owner backed out. #797: a hosted or Actions runner's scope is
   * fixed, so its dialog never opens (the Worker would answer 422 `runner-scope-fixed`); its card says why.
   */
  async editProjects(
    target: ManagedRunnerTarget & { readonly projects: readonly RunnerProjectOption[] },
  ): Promise<RunnerDto | null> {
    if (isRunnerScopeFixed(target.runner)) {
      return null;
    }
    const ref = this.sheet.open<RunnerDto, RunnerProjectsData>(RunnerProjectsDialog, {
      title: this.t('runners.scope.title'),
      width: 'wide',
      data: {
        accountId: target.accountId,
        runner: target.runner,
        projects: target.projects,
        ...(target.lead === undefined ? {} : { lead: target.lead }),
      },
    });
    return (await firstValueFrom(ref.closed)) ?? null;
  }

  /**
   * The runner check from its card (#1062): the wizard's panel in a sheet that starts the check as it opens. Resolves
   * once the owner closes it; a check changes nothing about the runner, so there is nothing to apply to the list.
   */
  async check(target: ManagedRunnerTarget & { readonly stored?: RunnerLastCheckDto }): Promise<void> {
    const ref = this.sheet.open<void, RunnerCheckData>(RunnerCheckDialog, {
      title: this.t('runners.check.dialogTitle', { name: target.runner.name }),
      width: 'wide',
      data: {
        accountId: target.accountId,
        runner: target.runner,
        ...(target.stored === undefined ? {} : { stored: target.stored }),
        ...(target.lead === undefined ? {} : { lead: target.lead }),
      },
    });
    await firstValueFrom(ref.closed);
  }

  async revoke(target: ManagedRunnerTarget): Promise<RevokeOutcome> {
    // Written by the confirm's action, read once the dialog closed.
    const seen: { revoked: RunnerDto | null; stale: boolean } = { revoked: null, stale: false };
    const confirmed = await this.sheet.confirm({
      title: this.t('runners.revoke.title', { name: target.runner.name }),
      message: this.t('runners.revoke.message'),
      items: [
        this.t('runners.revoke.itemKey'),
        this.t('runners.revoke.itemJobs'),
        this.t('runners.revoke.itemAgain'),
      ],
      confirmLabel: this.t('runners.revoke.confirm'),
      busyLabel: this.t('runners.revoke.busy'),
      tone: 'danger',
      action: async () => {
        const result = await this.api.revoke(target.accountId, target.runner.id);
        if (!result.ok) {
          seen.stale = result.failure.kind === 'revoked' || result.failure.kind === 'not-found';
          throw new ConfirmFailure(this.t(runnerFailureKeyOf(result.failure)));
        }
        seen.revoked = result.value;
      },
    });
    if (confirmed && seen.revoked !== null) {
      return { kind: 'revoked', runner: seen.revoked };
    }
    return seen.stale ? { kind: 'stale' } : { kind: 'cancelled' };
  }

  /**
   * Clears a runner's suspect mark (#492) after a confirmation that says what the mark meant: only for calls the
   * owner recognises; otherwise revoke. `stale` when the mark or the runner changed meanwhile.
   */
  async clearSuspect(target: ManagedRunnerTarget): Promise<ClearSuspectOutcome> {
    const seen: { cleared: RunnerDto | null; stale: boolean } = { cleared: null, stale: false };
    const confirmed = await this.sheet.confirm({
      title: this.t('runners.suspect.title', { name: target.runner.name }),
      message: this.t('runners.suspect.message'),
      items: [
        this.t('runners.suspect.itemYours'),
        this.t('runners.suspect.itemAgain'),
        this.t('runners.suspect.itemRevoke'),
      ],
      confirmLabel: this.t('runners.suspect.confirm'),
      busyLabel: this.t('runners.suspect.busy'),
      action: async () => {
        const result = await this.api.clearSuspect(target.accountId, target.runner.id);
        if (!result.ok) {
          seen.stale = STALE_KINDS.includes(result.failure.kind);
          throw new ConfirmFailure(this.t(runnerFailureKeyOf(result.failure)));
        }
        seen.cleared = result.value;
      },
    });
    if (confirmed && seen.cleared !== null) {
      return { kind: 'cleared', runner: seen.cleared };
    }
    return seen.stale ? { kind: 'stale' } : { kind: 'cancelled' };
  }

  /**
   * The sole owner claims a runner from before enrollers were recorded (#827). Final, so it asks first and says why;
   * a refusal keeps the dialog open with the reason.
   */
  async claimEnroller(target: ManagedRunnerTarget): Promise<ClaimEnrollerOutcome> {
    const seen: { claimed: RunnerDto | null; stale: boolean } = { claimed: null, stale: false };
    const confirmed = await this.sheet.confirm({
      title: this.t('runners.enroller.title', { name: target.runner.name }),
      message: this.t('runners.enroller.message'),
      items: [this.t('runners.enroller.itemOnlyYou'), this.t('runners.enroller.itemAudit')],
      confirmLabel: this.t('runners.enroller.confirm'),
      busyLabel: this.t('runners.enroller.busy'),
      action: async () => {
        const result = await this.api.claimEnroller(target.accountId, target.runner.id);
        if (!result.ok) {
          seen.stale = CLAIM_STALE_KINDS.includes(result.failure.kind);
          throw new ConfirmFailure(this.t(runnerFailureKeyOf(result.failure)));
        }
        seen.claimed = result.value;
      },
    });
    if (confirmed && seen.claimed !== null) {
      return { kind: 'claimed', runner: seen.claimed };
    }
    return seen.stale ? { kind: 'stale' } : { kind: 'cancelled' };
  }

  /** Withdraws a pending enrolment code (#492). `stale` when it was used, expired or withdrawn meanwhile. */
  async withdrawEnrolment(accountId: string, enrolment: PendingEnrolmentDto): Promise<WithdrawOutcome> {
    const seen: { withdrawn: boolean; stale: boolean } = { withdrawn: false, stale: false };
    const confirmed = await this.sheet.confirm({
      title: this.t('runners.pending.withdrawTitle', { name: enrolment.name }),
      message: this.t('runners.pending.withdrawMessage'),
      confirmLabel: this.t('runners.pending.withdrawConfirm'),
      busyLabel: this.t('runners.pending.withdrawBusy'),
      tone: 'danger',
      action: async () => {
        const result = await this.api.withdrawEnrolment(accountId, enrolment.id);
        if (!result.ok) {
          seen.stale = result.failure.kind === 'not-found';
          throw new ConfirmFailure(this.t(runnerFailureKeyOf(result.failure)));
        }
        seen.withdrawn = true;
      },
    });
    if (confirmed && seen.withdrawn) {
      return { kind: 'withdrawn' };
    }
    return seen.stale ? { kind: 'stale' } : { kind: 'cancelled' };
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
