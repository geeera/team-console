import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Chip, Icon, glyphHueOf, PickerButton, Switch, TeamGlyph } from '@console/shared/ui';
import type { TeamRole, TeamRoleSettings } from '@shared/contracts';
import { controlIdOf } from '../team-fields';
import { hasNoSwitch, isNeverOff, modelKeyOf } from '@console/entities/team-config';
import { glyphOfRole } from '@console/entities/team-graph';

/**
 * One role of the Roles ledger (#688, UX spec §3): name, switch, model button ("Opus 5.5 · high"), limits button
 * ("90 min · 400 turns · 5 at once") and, when the role differs from its preset, the word chip "Override" with its
 * own Reset. The five never-off roles carry a locked switch, focusable, with «Always on» under the name and linked by
 * `aria-describedby` together with the list's one line on why (`lockedNoteId`); `security` has no switch, only its reason. Read-only (a member) shows the values as text.
 */
@Component({
  selector: 'tc-role-row',
  imports: [Button, Chip, FormsModule, Icon, PickerButton, Switch, TeamGlyph, TranslocoPipe],
  templateUrl: './role-row.html',
  styleUrl: './role-row.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'role-row',
    role: 'listitem',
    '[class.role-row--off]': '!settings().enabled',
    '[attr.data-testid]': '"role-" + teamRole()',
    // The target of `#role-<role>` (team-config-url).
    '[id]': '"role-" + teamRole()',
    '[style.--role-hue]': 'hue()',
  },
})
export class RoleRow {
  readonly teamRole = input.required<TeamRole>();
  readonly settings = input.required<TeamRoleSettings>();
  readonly isOverridden = input(false);
  readonly readOnly = input(false);
  /** The inline error of this row's model or limits, already worded. */
  readonly modelError = input<string | null>(null);
  readonly limitsError = input<string | null>(null);
  /** The id of the list's one line on why locked roles stay on (#1649): a locked switch is described by it too. */
  readonly lockedNoteId = input<string | null>(null);

  readonly toggled = output<boolean>();
  readonly pickModel = output<void>();
  readonly editLimits = output<void>();
  readonly resetRole = output<void>();

  protected readonly nameId = computed(() => `${controlIdOf(`roles.${this.teamRole()}`)}-name`);
  protected readonly reasonId = computed(() => `${controlIdOf(`roles.${this.teamRole()}`)}-reason`);
  protected readonly switchId = computed(() => controlIdOf(`roles.${this.teamRole()}.enabled`));
  protected readonly modelId = computed(() => controlIdOf(`roles.${this.teamRole()}.model`));
  protected readonly limitsId = computed(() => controlIdOf(`roles.${this.teamRole()}.limits`));
  protected readonly isLocked = computed(() => isNeverOff(this.teamRole()));
  protected readonly hasSwitch = computed(() => !hasNoSwitch(this.teamRole()));
  protected readonly modelKey = computed(() => modelKeyOf(this.settings().model));
  /** #1183, #1259: the role's glyph and family hue, drawn under «Пульт»; a helper role has its own. */
  protected readonly glyph = computed(() => glyphOfRole(this.teamRole()));
  protected readonly hue = computed(() => glyphHueOf(this.glyph()));
  /** The line under the name: why the switch is locked, why there is none, or what "off" means. */
  protected readonly reasonKey = computed((): string | null => {
    if (!this.hasSwitch()) {
      return 'teamConfig.role.security';
    }
    if (this.isLocked()) {
      // The list says why once, above it (#1649); the team graph's quick edit keeps the whole `locked` line.
      return 'teamConfig.role.lockedShort';
    }
    return this.settings().enabled ? null : 'teamConfig.role.off';
  });
  /** «Всегда включена», then the list's reason for it; the row repeats only the first (#1649). */
  protected readonly switchDescribedBy = computed(() => {
    if (this.reasonKey() === null) {
      return null;
    }
    const note = this.lockedNoteId();
    return this.isLocked() && note !== null ? `${this.reasonId()} ${note}` : this.reasonId();
  });
  protected readonly modelDescribedBy = computed(() =>
    this.modelError() === null ? null : `${this.modelId()}-error`,
  );
  protected readonly limitsDescribedBy = computed(() =>
    this.limitsError() === null ? null : `${this.limitsId()}-error`,
  );
}
