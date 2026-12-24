import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, Icon, Receipt } from '@console/shared/ui';
import type { TeamRole } from '@shared/contracts';
import { isFieldOfRole, quickChangeTextOf } from '../quick-edit';
import { TeamQuickEditStore, type QuickEditSaved } from '../team-quick-edit.store';

/**
 * The quick edit's one line under the roles (#781 S4): what saving means, then the outcome of the last change —
 * «Сохранено · ревизия N» with «Отменить», or why nothing changed with the way on. One polite live region.
 */
@Component({
  selector: 'tc-quick-edit-status',
  imports: [Button, Icon, Receipt, TranslocoPipe],
  templateUrl: './quick-edit-status.html',
  styleUrl: './quick-edit-status.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuickEditStatus {
  readonly store = input.required<TeamQuickEditStore>();
  /** The roles whose controls are on screen: each says its own refused field; any other is said here. */
  readonly roles = input<readonly TeamRole[]>([]);

  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);
  private readonly live = viewChild.required<ElementRef<HTMLElement>>('live');

  protected readonly notice = computed(() => this.store().notice());
  /** A 422 that no role's control can show: the roles mark their own fields. */
  protected readonly invalidKey = computed(() => {
    const notice = this.notice();
    if (notice?.kind !== 'invalid' || this.roles().some((role) => isFieldOfRole(notice.field, role))) {
      return null;
    }
    return notice.field === 'access.source' ? 'teamConfig.access.hostedError' : 'teamConfig.error.invalid';
  });

  constructor() {
    // Undo and a 403 take away the control that had focus: it lands on the line that says what happened. The first
    // run is only the line appearing, not an outcome, so it must not pull focus into a panel that just opened.
    let isFirstRun = true;
    effect(() => {
      this.store().saved();
      this.notice();
      if (isFirstRun) {
        isFirstRun = false;
        return;
      }
      untracked(() =>
        afterNextRender(
          () => {
            if (document.activeElement === document.body) {
              this.live().nativeElement.focus();
            }
          },
          { injector: this.injector },
        ),
      );
    });
  }

  /** «Модель PM: Opus 5.5 → Sonnet 5» (#1547 P1-4): the Receipt's verb, the same wording for an edit or its undo. */
  protected changeText(saved: QuickEditSaved): string {
    return quickChangeTextOf(saved.change, saved.from, (key, params) =>
      this.transloco.translate(key, params),
    );
  }

  protected undo(): void {
    void this.store().undo(this.transloco.translate('teamQuickEdit.reasonUndo'));
  }

  protected retry(): void {
    void this.store().retry(this.transloco.translate('teamQuickEdit.reason'));
  }
}
