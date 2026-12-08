import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, DialogRef, SheetFooter } from '@console/shared/ui';
import type { StopMode } from '@shared/contracts';

let nextStopSheetId = 0;

/**
 * The owner's choice when stopping the team (#1035, copy approved 2026-11-30): «Завершить текущую задачу» first —
 * nothing new starts and the current job runs to its end — or «Остановить сейчас», today's hard cancel. Closes with
 * the chosen mode, or nothing for Cancel; the controls make the call and say how it went.
 */
@Component({
  selector: 'tc-orchestration-stop-sheet',
  imports: [Button, SheetFooter, TranslocoPipe],
  template: `
    <div class="stop-sheet" [id]="messageId" data-testid="orchestration-stop-sheet">
      <p class="stop-sheet__line">{{ 'orchestration.confirm.message' | transloco }}</p>
      <p class="stop-sheet__line">{{ 'orchestration.confirm.gracefulNote' | transloco }}</p>
      <p class="stop-sheet__note">{{ 'orchestration.confirm.note' | transloco }}</p>
    </div>
    <ng-template tcSheetFooter="primary">
      <button
        tc-button
        variant="primary"
        type="button"
        data-testid="orchestration-stop-graceful"
        (click)="ref.close('graceful')"
      >
        {{ 'orchestration.confirm.graceful' | transloco }}
      </button>
    </ng-template>
    <ng-template tcSheetFooter="secondary">
      <button tc-button type="button" data-testid="orchestration-stop-cancel" (click)="ref.close()">
        {{ 'orchestration.confirm.cancel' | transloco }}
      </button>
      <button
        tc-button
        variant="danger"
        type="button"
        data-testid="orchestration-stop-now"
        (click)="ref.close('now')"
      >
        {{ 'orchestration.confirm.now' | transloco }}
      </button>
    </ng-template>
  `,
  styles: `
    .stop-sheet {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }

    .stop-sheet__line,
    .stop-sheet__note {
      margin: 0;
    }

    .stop-sheet__note {
      color: var(--text-2);
      font-size: var(--fs-sm);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StopSheet {
  protected readonly ref = inject<DialogRef<StopMode>>(DialogRef);
  protected readonly messageId = `tc-orchestration-stop-${nextStopSheetId++}`;
}
