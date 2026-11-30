import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import {
  OrchestrationApi,
  orchestrationFailureKeyOf,
  type OrchestrationFailure,
} from '@console/entities/orchestration';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Callout } from '@console/shared/ui';
import type { NeedsYouProjectRef, OrchestrationWaitReason } from '@shared/contracts';

/** The run's wait as the row needs it: whose run, why it waits and its newest step. */
export interface OrchestrationWaitInput {
  readonly project: NeedsYouProjectRef;
  readonly reason: OrchestrationWaitReason;
  readonly steps: number;
}

/** One copy per reason (owner decision 2026-11-30 on #1035), shared with the board's controls. */
export const WAIT_KEYS: Readonly<Record<OrchestrationWaitReason, string>> = {
  owner: 'orchestration.wait.owner',
  'next-missing': 'orchestration.wait.nextMissing',
  'step-lost': 'orchestration.wait.stepLost',
  'step-cancelled': 'orchestration.wait.stepCancelled',
};

/** Refusals that only say the row is out of date (the run ended, or a pause now holds it): the list reads again. */
const STALE: ReadonlySet<OrchestrationFailure['kind']> = new Set(['idle', 'paused']);

let nextWaitId = 0;

/**
 * The Needs-you row of a console run that waits for the owner (#1035, ADR 0010 amendment): why, in the owner's
 * approved words, and «Продолжить», which wakes the run with its next step. A refusal that only means the row is
 * stale (no run, or a pause, which has its own row) reads the list again instead of saying anything; any other one is
 * worded by its kind under the button. Hosted for an owner only: the Worker sends the row to `canManage` callers.
 */
@Component({
  selector: 'tc-orchestration-wait',
  imports: [Button, Callout, TranslocoPipe],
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
        {{ textKey() | transloco: { step: wait().steps } }}
      </p>
      <div class="orchestration-wait__actions">
        <button
          tc-button
          variant="primary"
          type="button"
          data-testid="orchestration-continue"
          [loading]="isPending()"
          [off]="isPending()"
          [attr.aria-describedby]="failureKey() === null ? null : failureId"
          (click)="continueRun()"
        >
          {{ 'orchestration.wait.continue' | transloco }}
        </button>
      </div>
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

  readonly wait = input.required<OrchestrationWaitInput>();
  /** The run moved on (or the row was stale): the host reads Needs you again. */
  readonly resolved = output<void>();

  protected readonly titleId = `tc-orchestration-wait-${nextWaitId}`;
  protected readonly failureId = `tc-orchestration-wait-failure-${nextWaitId++}`;
  protected readonly isPending = signal(false);
  protected readonly failureKey = signal<string | null>(null);
  protected readonly textKey = computed(() => WAIT_KEYS[this.wait().reason]);

  protected async continueRun(): Promise<void> {
    if (this.isPending()) {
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
    } finally {
      this.isPending.set(false);
    }
  }
}
