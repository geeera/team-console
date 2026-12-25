import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Chip, TeamGlyph } from '@console/shared/ui';
import { GATE_ROLE_GLYPH, GATE_ROLE_ORDER, type GateAnswer } from './gate.model';

/**
 * The verdicts as the gate read them (#1556), for a project whose verdicts live on GitHub rather than in the console's
 * own rows: each role's verdict on the current or an earlier head, or none. The enums only; no reviewer text.
 */
@Component({
  selector: 'tc-gate-verdicts',
  imports: [Chip, TeamGlyph, TranslocoPipe],
  template: `
    <section
      class="tc-gate-block__frame"
      aria-labelledby="tc-gate-verdicts-title"
      data-testid="gate-verdicts"
    >
      <h2 id="tc-gate-verdicts-title" class="tc-gate-block__title">
        {{ 'gate.verdicts.title' | transloco }}
      </h2>
      <ul class="tc-gate-block__list">
        @for (row of rows(); track row.role) {
          <li
            class="tc-gate-block__verdict"
            [class.tc-gate-block__row--muted]="row.verdict === undefined"
            [attr.data-role]="row.role"
          >
            <div class="tc-gate-block__verdict-head">
              <span class="tc-gate-block__role"
                ><tc-team-glyph class="tc-pult-only" size="sm" hued [name]="glyph[row.role]" />{{
                  row.role
                }}</span
              >
              @if (row.verdict; as verdict) {
                <tc-chip
                  [tone]="verdict.verdict === 'APPROVED' ? 'success' : 'danger'"
                  data-testid="gate-verdict-value"
                >
                  {{
                    (verdict.verdict === 'APPROVED'
                      ? 'gate.verdicts.approved'
                      : 'gate.verdicts.changes-requested'
                    ) | transloco
                  }}
                </tc-chip>
                <span class="tc-gate-block__meta">
                  ({{ (verdict.current ? 'gate.verdicts.current' : 'gate.verdicts.stale') | transloco }})
                </span>
              } @else {
                <span>{{ 'gate.verdicts.none' | transloco }}</span>
              }
            </div>
          </li>
        }
      </ul>
    </section>
  `,
  styleUrl: './gate.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-gate-block' },
})
export class GateVerdicts {
  readonly gate = input.required<GateAnswer>();

  protected readonly glyph = GATE_ROLE_GLYPH;
  protected readonly rows = computed(() =>
    GATE_ROLE_ORDER.map((role) => ({ role, verdict: this.gate().verdicts[role] })),
  );
}
