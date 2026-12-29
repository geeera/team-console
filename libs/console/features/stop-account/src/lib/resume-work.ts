import { inject, Injectable } from '@angular/core';
import {
  AccountStopApi,
  accountStopGroupsOf,
  AccountStopsStore,
  StopWords,
} from '@console/entities/account-stop';
import { ProjectsStore } from '@console/entities/project';
import { NetworkStatus } from '@console/shared/api';
import { pluralKeyOf, TranslocoService } from '@console/shared/i18n';
import { ConfirmFailure, Sheet, type ConfirmItem, type ConfirmProgress } from '@console/shared/ui';
import type { AccountMembershipDto, AccountStopDetailsDto, AccountStopPersonDto } from '@shared/contracts';
import { closedFailure, listOf } from './confirm-words';

/**
 * «Возобновить работу» (#1559) for one account: its own confirmation, which lists what will start, then a request
 * naming the stop the owner saw, so a stale page never lifts a newer one.
 */
@Injectable({ providedIn: 'root' })
export class ResumeWork {
  private readonly api = inject(AccountStopApi);
  private readonly stops = inject(AccountStopsStore);
  private readonly projects = inject(ProjectsStore);
  private readonly network = inject(NetworkStatus);
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);
  private readonly words = inject(StopWords);

  /** Resolves `true` once the work is resumed; the caller reads the stop again either way. */
  open(account: Pick<AccountMembershipDto, 'id' | 'name'>, details: AccountStopDetailsDto): Promise<boolean> {
    return this.sheet.confirm({
      title: this.t('title', { account: account.name }),
      items: this.items(details),
      confirmLabel: this.t('ok'),
      busyLabel: this.t('busy'),
      action: (_input, progress) => this.resume(account.id, details.id, progress),
    });
  }

  private items(details: AccountStopDetailsDto): readonly ConfirmItem[] {
    const preview = details.preview;
    const starts =
      preview === null
        ? []
        : [
            ...(preview.queuedJobs > 0 ? [this.plural('queued', preview.queuedJobs)] : []),
            ...(preview.runs.length > 0
              ? [this.plural('runs', preview.runs.length, { projects: this.names(preview.runs) })]
              : []),
            ...(preview.pmMessages > 0 ? [this.plural('pm', preview.pmMessages)] : []),
          ];
    const staysOff =
      preview === null
        ? []
        : (
            [
              ['paused', preview.pausedProjects],
              ['budget', preview.budgetStoppedProjects],
              ['schedules', preview.switchedOffSchedules],
            ] as const
          ).flatMap(([key, slugs]) =>
            slugs.length > 0 ? [this.t(key, { projects: this.names(slugs) })] : [],
          );
    const silent = accountStopGroupsOf(details.jobs).waiting.flatMap((job) =>
      job.runner === null ? [] : [job.runner.name],
    );
    return [
      starts.length > 0
        ? { lead: this.t('startsLead'), text: starts.join(' ') }
        : { text: this.t('startsNothing') },
      ...(staysOff.length > 0 ? [{ lead: this.t('staysOffLead'), text: staysOff.join(' ') }] : []),
      ...(silent.length > 0 ? [{ text: this.t('silent', { runners: listOf([...new Set(silent)]) }) }] : []),
    ];
  }

  private async resume(
    accountId: string,
    stopId: string,
    progress: ConfirmProgress | undefined,
  ): Promise<void> {
    if (!this.network.online()) {
      throw new ConfirmFailure(this.t('err.offline'));
    }
    const resumed = await this.api.resume(accountId, stopId);
    if (resumed.ok) {
      this.stops.applyStoppedAt(accountId, null);
      return;
    }
    if (resumed.failure === 'forbidden') {
      throw closedFailure(this.t('err.forbidden'), this.transloco);
    }
    if (resumed.failure === 'session-expired') {
      throw new ConfirmFailure(this.transloco.translate('stop.confirm.err.session'));
    }
    progress?.checking(this.t('checking'));
    const read = await this.api.read(accountId);
    const details = read.ok ? read.value.details : null;
    if (!read.ok || details === null) {
      throw this.refreshFailure(this.t('err.unknown'));
    }
    this.stops.applyStoppedAt(accountId, read.value.stoppedAt);
    if (details.id !== stopId) {
      throw this.refreshFailure(this.t('err.superseded', { when: this.words.moment(details.stoppedAt) }));
    }
    if (details.resumedAt === null) {
      // Without an answer the request may still arrive after this read.
      if (resumed.failure === 'no-answer') {
        throw this.refreshFailure(this.t('err.unknown'));
      }
      throw new ConfirmFailure(this.t('err.notResumed'));
    }
    if (resumed.failure === 'already-resumed') {
      throw closedFailure(this.alreadyResumed(details.resumedAt, details.resumedBy), this.transloco);
    }
    // Our own request got through and only its answer was lost.
  }

  private alreadyResumed(resumedAt: string, by: AccountStopPersonDto | null): string {
    const when = this.words.moment(resumedAt);
    const name = by === null || by.you ? null : by.name;
    return name === null ? this.t('err.already', { when }) : this.t('err.alreadyBy', { when, name });
  }

  private refreshFailure(message: string): ConfirmFailure {
    return new ConfirmFailure(message, undefined, undefined, {
      confirm: 'close',
      confirmLabel: this.t('refresh'),
    });
  }

  private names(slugs: readonly string[]): string {
    return listOf(slugs.map((slug) => this.projects.bySlug(slug)?.displayName ?? slug));
  }

  private plural(key: string, n: number, params: Record<string, unknown> = {}): string {
    return this.t(pluralKeyOf(key, this.transloco.getActiveLang(), n), { n, ...params });
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(`stop.resume.${key}`, params);
  }
}
