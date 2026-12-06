import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, Icon } from '@console/shared/ui';
import { TeamQuickEditStore } from '../team-quick-edit.store';

/**
 * The quick edit's one line under the roles (#781 S4): what saving means, then the outcome of the last change —
 * «Сохранено · ревизия N» with «Отменить», or why nothing changed with the way on. One polite live region.
 */
@Component({
  selector: 'tc-quick-edit-status',
  imports: [Button, Icon, TranslocoPipe],
  templateUrl: './quick-edit-status.html',
  styleUrl: './quick-edit-status.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuickEditStatus {
  readonly store = input.required<TeamQuickEditStore>();

  private readonly transloco = inject(TranslocoService);

  protected readonly notice = computed(() => this.store().notice());
  /** A 422 that no role's control can show: the roles mark their own fields. */
  protected readonly isOtherInvalid = computed(() => {
    const notice = this.notice();
    return notice?.kind === 'invalid' && !notice.field.startsWith('roles.');
  });

  protected undo(): void {
    void this.store().undo(this.transloco.translate('teamQuickEdit.reasonUndo'));
  }

  protected retry(): void {
    void this.store().retry(this.transloco.translate('teamQuickEdit.reason'));
  }
}
