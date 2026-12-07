import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { modelKeyOf } from '@console/entities/team-config';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Icon, Segment, SegmentedRadio, Switch } from '@console/shared/ui';
import type { TeamModel, TeamRole } from '@shared/contracts';
import { isFieldOfRole, quickModelsOf, quickSwitchKindOf } from '../quick-edit';
import { TeamQuickEditStore } from '../team-quick-edit.store';

/**
 * One role's quick controls in the graph's details (#781 S4, variant Б): its switch and its model. Each change is
 * saved at once by the store; until the answer the node keeps the held value, and a refused change puts the control
 * back. Rendered only while the store says the caller may edit.
 */
@Component({
  selector: 'tc-quick-edit-role',
  imports: [Icon, ReactiveFormsModule, Segment, SegmentedRadio, Switch, TranslocoPipe],
  templateUrl: './quick-edit-role.html',
  styleUrl: './quick-edit-role.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuickEditRole {
  readonly store = input.required<TeamQuickEditStore>();
  readonly role = input.required<TeamRole>();

  private readonly transloco = inject(TranslocoService);

  protected readonly enabled = new FormControl(false, { nonNullable: true });
  protected readonly model = new FormControl<TeamModel | null>(null);

  protected readonly switchKind = computed(() => quickSwitchKindOf(this.role()));
  protected readonly models = computed(() => quickModelsOf(this.role()));
  protected readonly settings = computed(() => this.store().resolved()?.roles[this.role()] ?? null);
  protected readonly isSaving = computed(() => this.store().isSaving());
  protected readonly reasonId = computed(() => `tc-quick-reason-${this.role()}`);
  protected readonly errorId = computed(() => `tc-quick-error-${this.role()}`);
  protected readonly radioName = computed(() => `tc-quick-model-${this.role()}`);
  /** A 422 that names this role's switch or model is said under it. */
  protected readonly hasError = computed(() => {
    const notice = this.store().notice();
    return notice?.kind === 'invalid' && isFieldOfRole(notice.field, this.role());
  });
  protected readonly modelKey = modelKeyOf;

  constructor() {
    effect(() => {
      const settings = this.settings();
      this.store().resets();
      if (settings === null) {
        return;
      }
      untracked(() => {
        this.enabled.setValue(settings.enabled, { emitEvent: false });
        this.model.setValue(settings.model, { emitEvent: false });
        if (settings.enabled) {
          this.model.enable({ emitEvent: false });
        } else {
          this.model.disable({ emitEvent: false });
        }
      });
    });
    this.enabled.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(
        (value) => void this.store().apply({ role: this.role(), key: 'enabled', value }, this.reason()),
      );
    this.model.valueChanges.pipe(takeUntilDestroyed()).subscribe((value) => {
      if (value !== null) {
        void this.store().apply({ role: this.role(), key: 'model', value }, this.reason());
      }
    });
  }

  private reason(): string {
    return this.transloco.translate('teamQuickEdit.reason');
  }
}
