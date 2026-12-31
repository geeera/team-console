import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  OrchestrationApi,
  orchestrationFailureKeyOf,
  type OrchestrationFailure,
} from '@console/entities/orchestration';
import { projectRunRouteOf } from '@console/entities/project';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Callout, Icon } from '@console/shared/ui';
import { WAIT_KEYS } from './wait-keys';
import type { NeedsYouProjectRef, OrchestrationWaitReason } from '@shared/contracts';

/** The run's wait as the row needs it: whose run, why it waits and its newest step. */
export interface OrchestrationWaitInput {
  readonly project: NeedsYouProjectRef;
  readonly reason: OrchestrationWaitReason;
  readonly steps: number;
  /** The runner's stall watcher reminded the step and still got no plan (#1320 S2); only with `next-missing`. */
  readonly stall?: { readonly nudges: number };
}

/** Refusals that only say the row is out of date (the run ended, or a pause now holds it): the list reads again. */
const STALE: ReadonlySet<OrchestrationFailure['kind']> = new Set(['idle', 'paused']);

/** A `next-missing` after the runner's reminders: «обновите раннер» would be the wrong advice. */
const STALLED_KEY = 'orchestration.wait.nextMissingStalled';

let nextWaitId = 0;

/**
 * The Needs-you row of a console run that waits for the owner (#1035, ADR 0010 amendment): why, in the owner's
 * approved words, and «Продолжить», which wakes the run with its next step. A refusal that only means the row is
 * stale (no run, or a pause, which has its own row) reads the list again instead of saying anything; any other one is
 * worded by its kind under the button. Hosted for an owner only: the Worker sends the row to `canManage` callers.
 * A `next-missing` the runner's stall watcher escalated (#1320 S3) says so instead of «обновите раннер», and links the
 * run, so the owner can read the step's summary before continuing.
 */
@Component({
  selector: 'tc-orchestration-wait',
  imports: [Button, Callout, Icon, RouterLink, TranslocoPipe],
  template: `
    <section
      tc-callout
      tone="warning"
      class="orchestration-wait"
      data-testid="orchestration-wait"
      [attr.data-project]="wait().project.slug"
      [attr.data-reason]="wait().reason"
      [attr.aria-labelledby]="titleId"
    >
      <h2 tc-callout-title [id]="titleId">{{ wait().project.name }}</h2>
      <p class="orchestration-wait__body" data-testid="orchestration-wait-body">
        {{ textKey() | transloco: { step: wait().steps, nudges: wait().stall?.nudges ?? 0 } }}
      </p>
      <div class="orchestration-wait__actions">
        <button
          tc-button
          variant="primary"
          type="button"
          data-testid="orchestration-continue"
          [loading]="isPending()"
          [off]="isPending() || offReason() !== null"
          [attr.aria-disabled]="offReason() === null ? null : 'true'"
          [attr.aria-describedby]="offReason() !== null ? reasonId : failureKey() === null ? null : failureId"
          (click)="continueRun()"
        >
          {{ 'orchestration.wait.continue' | transloco }}
        </button>
        @if (isStalled()) {
          <a tc-button data-testid="orchestration-wait-open-run" [routerLink]="runLink()">{{
            'run.openRun' | transloco
          }}</a>
        }
        @if (wait().reason === 'kind-not-run') {
          <a tc-button routerLink="/settings/runners" data-testid="orchestration-wait-open-runners">
            {{ 'runners.help.openRunners' | transloco }}<tc-icon name="chevron-right" size="sm" />
          </a>
        }
      </div>
      @if (offReason(); as reason) {
        <p class="orchestration-wait__reason" data-testid="orchestration-wait-reason" [id]="reasonId">
          {{ reason | transloco }}
        </p>
      }
      <p
        class="orchestration-wait__failure"
        role="status"
        data-testid="orchestration-wait-failure"
        [id]="failureId"
      >
        @if (failureKey(); as key) {
          {{ key | transloco }}
        }
      </p>
    </section>
  `,
  styles: `
    .orchestration-wait__body,
    .orchestration-wait__failure {
      margin: 0;
    }

    .orchestration-wait__actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
      margin-top: var(--space-3);
    }

    .orchestration-wait__reason {
      margin: var(--space-2) 0 0;
      font-size: var(--fs-sm);
    }

    .orchestration-wait__failure {
      margin-top: var(--space-2);
      font-size: var(--fs-sm);
      color: var(--danger-text);
    }

    .orchestration-wait__failure:empty {
      display: none;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OrchestrationWait {
  private readonly api = inject(OrchestrationApi);

  /** The i18n key of why nothing may start now (#1559); `null` when it may. */
  readonly offReason = input<string | null>(null);
  readonly wait = input.required<OrchestrationWaitInput>();
  /** The run moved on (or the row was stale): the host reads Needs you again. */
  readonly resolved = output<void>();
  /** Refused with 409 `account-stopped`: the host reads the stop again. */
  readonly refusedByStop = output<void>();

  protected readonly titleId = `tc-orchestration-wait-${nextWaitId}`;
  protected readonly failureId = `tc-orchestration-wait-failure-${nextWaitId++}`;
  protected readonly reasonId = `${this.failureId}-reason`;
  protected readonly isPending = signal(false);
  /** Cleared when the reason changes: the reason then says the same, and after a resume it is no longer true. */
  protected readonly failureKey = linkedSignal<string | null, string | null>({
    source: this.offReason,
    computation: () => null,
  });
  protected readonly isStalled = computed(
    () => this.wait().reason === 'next-missing' && this.wait().stall !== undefined,
  );
  protected readonly textKey = computed(() =>
    this.isStalled() ? STALLED_KEY : WAIT_KEYS[this.wait().reason],
  );
  protected readonly runLink = computed(() => projectRunRouteOf(this.wait().project.slug));

  protected async continueRun(): Promise<void> {
    if (this.isPending() || this.offReason() !== null) {
      return;
    }
    this.isPending.set(true);
    this.failureKey.set(null);
    try {
      const result = await this.api.continue(this.wait().project.slug);
      if (result.ok || STALE.has(result.failure.kind)) {
        this.resolved.emit();
        return;
      }
      this.failureKey.set(orchestrationFailureKeyOf(result.failure));
      if (result.failure.kind === 'account-stopped') {
        this.refusedByStop.emit();
      }
    } finally {
      this.isPending.set(false);
    }
  }
}
