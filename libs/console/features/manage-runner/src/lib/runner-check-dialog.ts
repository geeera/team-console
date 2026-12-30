import { LiveAnnouncer } from '@angular/cdk/a11y';
import { afterNextRender, ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { ProjectsStore } from '@console/entities/project';
import {
  AcceptRepository,
  POLL_FAILURES_SHOWN,
  RunnerCheckFlow,
  RunnerCheckPanel,
  RunnerCheckWatch,
  runnerPlatformOf,
  storedCheckViewOf,
} from '@console/entities/runner';
import { NetworkStatus } from '@console/shared/api';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Banner, Button, DIALOG_DATA, DialogRef, Icon, SheetFooter } from '@console/shared/ui';
import { knownRunnerPlatformOf, type RunnerDto, type RunnerLastCheckDto } from '@shared/contracts';

export interface RunnerCheckData {
  readonly accountId: string;
  readonly runner: RunnerDto;
  /**
   * #1552: the runner help opens the panel on this stored check and starts nothing (an automatic open must not act on
   * the machine); «Проверить снова» starts one. Without it the panel starts a check as the sheet opens.
   */
  readonly stored?: RunnerLastCheckDto;
  /** #1552: a line above the panel saying why the help opened it, already translated. */
  readonly lead?: string;
}

/**
 * «Проверить» on a runner card (#1062, owner decision 6 on #1059): the wizard's «Проверка раннера» panel in a sheet
 * of its own, with the same routes, limits, states and copy. The owner asked for it, so it starts as the sheet opens
 * (below the minimum version it shows C8 with no request; offline it waits in C0). «Закрыть» always closes, in every
 * state, with no confirm: the check ends on the runner by itself and changes nothing there (§12.1.3). The flow and
 * its watch are provided here, so closing the sheet stops every timer.
 */
@Component({
  selector: 'tc-runner-check-dialog',
  imports: [AcceptRepository, Banner, Button, Icon, RunnerCheckPanel, SheetFooter, TranslocoPipe],
  providers: [RunnerCheckWatch, RunnerCheckFlow],
  template: `
    <div class="runner-check-dialog">
      @if (data.lead; as lead) {
        <p class="runner-check-dialog__lead" data-testid="runner-check-lead">{{ lead }}</p>
      }
      @if (!network.online()) {
        <div tc-banner tone="warning" role="status" data-testid="runner-check-offline">
          <tc-icon tc-banner-icon name="alert" size="sm" />
          <p tc-banner-text>{{ 'runners.check.banner.offline' | transloco }}</p>
        </div>
      } @else if (flow.rateLimitedFor(); as seconds) {
        <div tc-banner tone="warning" role="status" data-testid="runner-check-poll-limited">
          <tc-icon tc-banner-icon name="alert" size="sm" />
          <p tc-banner-text>{{ 'runners.check.banner.rateLimited' | transloco: { seconds } }}</p>
        </div>
      } @else if (pollFailing()) {
        <div tc-banner tone="warning" role="status" data-testid="runner-check-poll-failing">
          <tc-icon tc-banner-icon name="alert" size="sm" />
          <p tc-banner-text>{{ 'runners.check.banner.pollFailing' | transloco }}</p>
        </div>
      }
      <tc-runner-check-panel
        [view]="flow.view()"
        [platform]="platform"
        [headingLevel]="3"
        [canStart]="!flow.forbidden()"
        [browserOnline]="network.online()"
        [retryReady]="flow.retryReady()"
        [queuedSlow]="flow.queuedSlow()"
        (start)="press()"
      />
      @if (flow.failureKey(); as key) {
        <div tc-banner tone="danger" role="alert" data-testid="runner-check-error">
          <tc-icon tc-banner-icon name="alert" size="sm" />
          <p tc-banner-text>{{ key | transloco }}</p>
        </div>
      }
      @if (projects().length > 0) {
        <details data-testid="runner-check-repositories">
          <summary>{{ 'runners.acceptRepository.title' | transloco }}</summary>
          <p>{{ 'runners.acceptRepository.body' | transloco }}</p>
          @for (project of projects(); track project.slug) {
            <h3 class="runner-check-dialog__project">{{ project.displayName }} · {{ project.repo }}</h3>
            <tc-accept-repository [slug]="project.slug" [repo]="project.repo" [platform]="knownPlatform" />
          }
        </details>
      }
    </div>
    <ng-template tcSheetFooter="primary">
      <button tc-button type="button" variant="primary" data-testid="runner-check-close" (click)="close()">
        {{ 'ui.close' | transloco }}
      </button>
    </ng-template>
  `,
  styles: `
    .runner-check-dialog {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-4);
    }

    .runner-check-dialog__project {
      margin: var(--space-3) 0 var(--space-1);
      font-size: var(--fs-sm);
    }

    .runner-check-dialog__lead {
      margin: 0;
      max-width: var(--measure);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunnerCheckDialog {
  protected readonly data = inject<RunnerCheckData>(DIALOG_DATA);
  private readonly ref = inject<DialogRef<void>>(DialogRef);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly transloco = inject(TranslocoService);
  protected readonly flow = inject(RunnerCheckFlow);
  protected readonly network = inject(NetworkStatus);

  protected readonly platform = runnerPlatformOf(this.data.runner);
  /** `null` shows the command of both systems: a guess could give one that does not exist on that computer. */
  protected readonly knownPlatform = knownRunnerPlatformOf(
    this.data.runner.isolation,
    this.data.runner.host.os,
  );
  private readonly registry = inject(ProjectsStore);
  /** The projects this runner serves: the smoke check reads no repository, so a refused one is accepted from here. */
  protected readonly projects = computed(() =>
    this.data.runner.servedProjects.flatMap(({ slug }) => this.registry.bySlug(slug) ?? []),
  );
  protected readonly pollFailing = computed(() => this.flow.failedPolls() >= POLL_FAILURES_SHOWN);

  constructor() {
    // After the first render, so the sheet's own focus and name are read before the start is announced.
    afterNextRender(() => {
      const stored = this.data.stored;
      if (stored !== undefined) {
        this.flow.review(
          {
            accountId: this.data.accountId,
            runnerId: this.data.runner.id,
            platform: this.platform,
            belowMinimum: this.data.runner.belowMinimum,
            browserOnline: this.network.online(),
          },
          storedCheckViewOf(stored),
        );
        return;
      }
      const started = this.flow.open({
        accountId: this.data.accountId,
        runnerId: this.data.runner.id,
        platform: this.platform,
        belowMinimum: this.data.runner.belowMinimum,
        browserOnline: this.network.online(),
      });
      if (!started && this.data.runner.belowMinimum) {
        void this.announcer.announce(this.transloco.translate('runners.check.outdated.title'), 'polite');
      }
    });
  }

  /** «Проверить» / «Проверить снова»: not while the browser is offline (§12.4 C0). */
  protected press(): void {
    if (this.network.online()) {
      void this.flow.press();
    }
  }

  protected close(): void {
    this.ref.close();
  }
}
