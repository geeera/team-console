import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { VerdictShadowDto } from '@shared/contracts';
import { TranslocoPipe } from '@console/shared/i18n';
import { Chip, TeamGlyph, type ChipTone } from '@console/shared/ui';
import {
  GATE_ROLE_GLYPH,
  gateOutcomeOf,
  requirementRowsOf,
  type GateAnswer,
  type GateOutcome,
} from './gate.model';

const OUTCOME_TONE: Readonly<Record<GateOutcome, ChipTone>> = {
  passed: 'success',
  blocked: 'danger',
  unjudged: 'warning',
};

/**
 * The console's merge gate of one pull request (#1106): the outcome, which gate decides, the shadow compare while
 * GitHub's decides, the required roles with the gate's reasons, and what is missing. Every text from the gate (`why`,
 * `missing`, `security_reasons`) is interpolated, never rendered as markup.
 */
@Component({
  selector: 'tc-gate-card',
  imports: [Chip, TeamGlyph, TranslocoPipe],
  templateUrl: './gate-card.html',
  styleUrl: './gate.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-gate-block' },
})
export class GateCard {
  readonly gate = input.required<GateAnswer>();
  /** The newest shadow compare of the pull request; shown only while GitHub's gate decides. */
  readonly shadow = input<VerdictShadowDto | null>(null);

  protected readonly outcome = computed(() => gateOutcomeOf(this.gate()));
  protected readonly tone = computed(() => OUTCOME_TONE[this.outcome()]);
  protected readonly glyph = GATE_ROLE_GLYPH;
  protected readonly requirements = computed(() => requirementRowsOf(this.gate()));
  /** On the GitHub tracker this judgement is the only one the console has: nothing to compare it with (#1556). */
  protected readonly judgesConsoleTracker = computed(() => this.gate().source === 'console');
  protected readonly isShadow = computed(
    () => this.judgesConsoleTracker() && this.gate().gate_source === 'github',
  );
}
