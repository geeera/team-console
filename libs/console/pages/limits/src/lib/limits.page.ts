import { ChangeDetectionStrategy, Component, inject, OnInit, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { RunnerLimitsStore } from '@console/entities/runner-limits';
import { RunnersStore } from '@console/entities/runner';
import { LimitsPanel } from '@console/widgets/limits-panel';
import { map } from 'rxjs';

/**
 * `/limits` (#1326 S2): the account owner's «Лимиты». Which account comes from the runners store (the account the
 * caller owns, as Settings › Runners reads it); a member or a caller with no account gets the forbidden block without
 * a read, and the Worker answers 403 anyway. `?runner=<id>` focuses that runner's card. Lazy, via `loadComponent`.
 */
@Component({
  selector: 'tc-limits-page',
  imports: [LimitsPanel],
  template: `
    <div class="tc-page tc-page--cards tc-page-grid">
      <tc-limits-panel [focusRunner]="focusRunner() ?? null" />
    </div>
  `,
  providers: [RunnerLimitsStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LimitsPage implements OnInit {
  private readonly runners = inject(RunnersStore);
  private readonly store = inject(RunnerLimitsStore);
  private readonly panel = viewChild(LimitsPanel);

  protected readonly focusRunner = toSignal(
    inject(ActivatedRoute).queryParamMap.pipe(map((params) => params.get('runner'))),
  );

  ngOnInit(): void {
    void this.resolve();
  }

  /** The route's `canDeactivate`: an unsaved rule asks first. */
  canLeave(): Promise<boolean> {
    return this.panel()?.confirmLeave() ?? Promise.resolve(true);
  }

  private async resolve(): Promise<void> {
    await this.runners.ready();
    const status = this.runners.status();
    if (status === 'error') {
      this.store.markFailed(async () => {
        await this.runners.load();
        await this.resolve();
      });
      return;
    }
    const account = this.runners.account();
    if (status === 'forbidden' || account === null) {
      this.store.markForbidden();
      return;
    }
    await this.store.start(account.id);
  }
}
