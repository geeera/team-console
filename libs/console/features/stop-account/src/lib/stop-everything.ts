import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { AccountStopApi, AccountStopsStore, type StopFailure } from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { NetworkStatus } from '@console/shared/api';
import { TranslocoService } from '@console/shared/i18n';
import { ConfirmFailure, Sheet, type ConfirmItem, type ConfirmProgress } from '@console/shared/ui';
import { closedFailure, listOf } from './confirm-words';

export const STOP_PAGE_URL = '/stop';

/** Router state of a navigation that should land on the page's heading. */
export const FOCUS_HEADING_STATE = { focusHeading: true } as const;

/**
 * `not-stopped`: the console answered and the account's work goes on; `unknown`: it could not be read again, or the
 * request had no answer and may still arrive after the read.
 */
type StopOutcome = 'stopped' | 'not-stopped' | 'switched-off' | 'unknown' | 'forbidden' | 'session-expired';

/**
 * «Остановить всё» (#1559): one confirmation for every account the person owns, then one request per account. A
 * request that may have got through is looked up before anything is said about it. Once any account is stopped the
 * stop page opens; an account that is not says so there.
 */
@Injectable({ providedIn: 'root' })
export class StopEverything {
  private readonly api = inject(AccountStopApi);
  private readonly stops = inject(AccountStopsStore);
  private readonly projects = inject(ProjectsStore);
  private readonly network = inject(NetworkStatus);
  private readonly sheet = inject(Sheet);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);

  /** Resolves `true` once at least one account is stopped and the stop page is shown. */
  async open(): Promise<boolean> {
    const isStopped = await this.sheet.confirm({
      title: this.t(this.stops.owned().length > 1 ? 'titleMany' : 'title'),
      items: this.items(),
      note: this.t('note'),
      confirmLabel: this.t('ok'),
      cancelLabel: this.t('cancel'),
      busyLabel: this.t('busy'),
      tone: 'danger',
      action: (_input, progress) => this.stopAll(progress),
    });
    if (isStopped) {
      await this.router.navigateByUrl(STOP_PAGE_URL, { state: FOCUS_HEADING_STATE });
    }
    return isStopped;
  }

  private items(): readonly ConfirmItem[] {
    const owned = this.stops.owned();
    const ownedIds = new Set(owned.map((account) => account.id));
    // A project without an account comes from an API that knew one account only: it is the owner's.
    const outside = this.projects
      .active()
      .filter(
        ({ tracker, accountId }) =>
          tracker === 'github' && (accountId === undefined || ownedIds.has(accountId)),
      )
      .map((project) => project.displayName);
    const item = (key: string, params?: Record<string, unknown>): ConfirmItem => ({
      lead: this.t(`${key}Lead`),
      text: this.t(key, params),
    });
    return [
      ...(owned.length > 1
        ? [item('accounts', { names: listOf(owned.map((account) => account.name)) })]
        : []),
      item('stops'),
      item('lost'),
      item('kept'),
      ...(outside.length > 0 ? [item('outside', { projects: listOf(outside) })] : []),
      ...(this.stops.memberships().some((account) => account.role === 'member')
        ? [{ text: this.t('members') }]
        : []),
    ];
  }

  private async stopAll(progress: ConfirmProgress | undefined): Promise<void> {
    if (!this.network.online()) {
      throw new ConfirmFailure(this.t('err.offline'));
    }
    const owned = this.stops.owned();
    const outcomes = await Promise.all(owned.map((account) => this.stopOne(account.id, progress)));
    if (outcomes.includes('stopped')) {
      owned.forEach(({ id }, index) => this.stops.setStopFailure(id, failureOf(outcomes[index])));
      // An account the person came to own since the last read was not stopped: the page then shows its work going on.
      void this.stops.refresh();
      return;
    }
    // The least certain answer speaks for all of them: "not stopped" is only said when it is known of each.
    if (outcomes.includes('unknown')) {
      throw new ConfirmFailure(this.t('err.unknown'), undefined, undefined, { confirmLabel: this.t('ok') });
    }
    if (outcomes.includes('session-expired')) {
      // The app root puts the sign-in over the whole screen; these words are only underneath it.
      throw new ConfirmFailure(this.t('err.session'));
    }
    if (outcomes.includes('switched-off')) {
      void this.stops.refresh();
      throw closedFailure(this.t('err.off'), this.transloco);
    }
    if (outcomes.includes('not-stopped')) {
      throw new ConfirmFailure(this.t('err.notStopped'));
    }
    throw closedFailure(this.t('err.forbidden'), this.transloco);
  }

  private async stopOne(accountId: string, progress: ConfirmProgress | undefined): Promise<StopOutcome> {
    const pressed = await this.api.stop(accountId);
    if (pressed.ok) {
      this.stops.applyStop(accountId, pressed.value);
      return 'stopped';
    }
    if (
      pressed.failure === 'forbidden' ||
      pressed.failure === 'session-expired' ||
      pressed.failure === 'switched-off'
    ) {
      return pressed.failure;
    }
    progress?.checking(this.t('checking'));
    const read = await this.api.read(accountId);
    if (!read.ok) {
      return read.failure === 'session-expired' ? 'session-expired' : 'unknown';
    }
    this.stops.applyStoppedAt(accountId, read.value.stoppedAt);
    if (read.value.stoppedAt !== null) {
      return 'stopped';
    }
    // Any answer, an error too, means the press is over and the read above is final; without one it may still land.
    return pressed.failure === 'no-answer' ? 'unknown' : 'not-stopped';
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(`stop.confirm.${key}`, params);
  }
}

function failureOf(outcome: StopOutcome | undefined): StopFailure | null {
  if (outcome === 'stopped') {
    return null;
  }
  return outcome === 'unknown' || outcome === undefined ? 'unknown' : 'failed';
}
