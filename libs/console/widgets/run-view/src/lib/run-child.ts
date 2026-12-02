import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { JOB_STATE_ICONS, JobEventTail } from '@console/entities/job';
import { elapsedMsOf, isLeaseLapsed, jobOutcomeTextOf } from '@console/entities/orchestration';
import { TranslocoPipe } from '@console/shared/i18n';
import { LocalDurationPipe } from './duration';
import { Chip, Icon, type ChipTone } from '@console/shared/ui';
import type { JobEventDto, JobState, OrchestrationRunChildDto } from '@shared/contracts';
import { RunSummary } from './run-summary';

const TONES: Readonly<Record<JobState, ChipTone>> = {
  queued: 'neutral',
  claimed: 'warning',
  running: 'warning',
  finished: 'success',
  failed: 'danger',
  lost: 'danger',
  cancelled: 'neutral',
};

/** `owner/name` as GitHub spells a repository: the only repository a PR link is built for. */
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const isDotSegment = (repo: string): boolean => repo.split('/').some((part) => part === '.' || part === '..');

/** A PR link built from numbers alone (UX spec #1036 §6): never from a step's text. */
export function pullRequestUrlOf(repo: string | null, number: number): string | null {
  return repo !== null &&
    REPO.test(repo) &&
    !isDotSegment(repo) &&
    Number.isSafeInteger(number) &&
    number >= 1
    ? `https://github.com/${repo}/pull/${String(number)}`
    : null;
}

/**
 * One child of a step (UX spec #1036 §3.5): «Задача #412 · Разработчик · Выполняется · идёт 18 мин · PR #455», or
 * «Ревью · QA». The running one shows the tail of its events; a failed or lost one its line. Runner names are never
 * shown here (a member reads the same view). Runner and model text is plain, `dir="auto"`, clamped.
 */
@Component({
  selector: 'tc-run-child',
  imports: [Chip, Icon, JobEventTail, LocalDurationPipe, RunSummary, TranslocoPipe],
  template: `
    <div
      class="run-child"
      data-testid="run-child"
      [attr.data-state]="job().state"
      [attr.data-kind]="job().kind"
    >
      <p class="run-child__line">
        <tc-icon class="run-child__mark" [name]="mark()" size="sm" />
        <span class="run-child__title">
          @if (job().kind === 'review') {
            {{ 'run.child.review' | transloco: { role: (roleKey() | transloco) } }}
          } @else {
            {{ 'run.child.task' | transloco: { item: items() } }}
          }
        </span>
        @if (job().kind === 'task') {
          <span class="run-child__role">{{ roleKey() | transloco }}</span>
        }
        <tc-chip [tone]="tone()" data-testid="run-child-state">{{
          'jobs.state.' + job().state | transloco
        }}</tc-chip>
        @if (elapsed(); as ms) {
          <span class="run-child__meta">{{
            'run.child.elapsed' | transloco: { duration: (ms | localDuration) }
          }}</span>
        }
        @if (job().attempt > 1) {
          <span class="run-child__meta">{{ 'jobs.card.attempt' | transloco }} {{ job().attempt }}</span>
        }
        @if (child().prNumber; as pr) {
          @if (prUrl(); as url) {
            <a
              class="run-child__pr"
              data-testid="run-child-pr"
              [href]="url"
              target="_blank"
              rel="noopener noreferrer"
              >{{ 'run.child.pr' | transloco: { n: pr } }}</a
            >
          } @else {
            <span class="run-child__meta" data-testid="run-child-pr">{{
              'run.child.pr' | transloco: { n: pr }
            }}</span>
          }
        }
      </p>
      @if (isLapsed()) {
        <p class="run-child__note" data-testid="run-child-lapsed">
          <tc-icon name="alert" size="sm" />{{ 'run.leaseLapsed' | transloco }}
        </p>
      }
      @if (outcome(); as text) {
        <tc-run-summary [text]="text" />
      }
      @if (isHeld() && events().length > 0) {
        <details class="run-child__events" open>
          <summary>{{ 'run.events.toggle' | transloco }}</summary>
          <tc-job-event-tail [events]="events()" [label]="'run.events.toggle' | transloco" />
        </details>
      }
    </div>
  `,
  styles: `
    .run-child {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
    }

    .run-child__line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-1) var(--space-2);
      margin: 0;
    }

    .run-child__title {
      font-weight: var(--fw-semibold);
    }

    .run-child__role,
    .run-child__meta,
    .run-child__note {
      color: var(--text-2);
      font-size: var(--fs-sm);
    }

    .run-child__pr {
      display: inline-flex;
      align-items: center;
      min-height: var(--control-h-touch);
      color: var(--accent-text);
      font-size: var(--fs-sm);
    }

    .run-child__note {
      display: flex;
      align-items: flex-start;
      gap: var(--space-1);
      margin: 0;
    }

    .run-child__events summary {
      min-height: var(--control-h-touch);
      display: flex;
      align-items: center;
      color: var(--text-2);
      font-size: var(--fs-sm);
      cursor: pointer;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunChild {
  readonly child = input.required<OrchestrationRunChildDto>();
  readonly repo = input<string | null>(null);
  readonly events = input<readonly JobEventDto[]>([]);
  /** The moment the view judges elapsed time and leases against: the last read, not a ticking clock. */
  readonly nowMs = input.required<number>();

  protected readonly job = computed(() => this.child().job);
  protected readonly mark = computed(() => JOB_STATE_ICONS[this.job().state]);
  protected readonly tone = computed(() => TONES[this.job().state]);
  protected readonly roleKey = computed(() => `teamConfig.role.name.${this.job().role}`);
  protected readonly items = computed(() => this.job().items.join(', #'));
  protected readonly isHeld = computed(
    () => this.job().state === 'claimed' || this.job().state === 'running',
  );
  protected readonly elapsed = computed(() => elapsedMsOf(this.job(), this.nowMs()));
  protected readonly isLapsed = computed(() => isLeaseLapsed(this.job(), this.nowMs()));
  protected readonly outcome = computed(() => (this.isHeld() ? null : jobOutcomeTextOf(this.job())));
  protected readonly prUrl = computed(() => {
    const pr = this.child().prNumber;
    return pr === null ? null : pullRequestUrlOf(this.repo(), pr);
  });
}
