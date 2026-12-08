import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { VerdictDto } from '@shared/contracts';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Chip, Seal, TeamGlyph } from '@console/shared/ui';
import { GATE_ROLE_GLYPH, GATE_ROLE_ORDER, gateRoleOf, shortShaOf, verdictRowsOf } from './gate.model';

const FOLD_LINES = 6;
const FOLD_CHARS = 480;

/**
 * A pull request's verdict rows (#1106): the newest of each role first, then the earlier ones behind a toggle. The
 * body is the reviewer's plain text — interpolated with `pre-wrap`, never markdown or HTML — and folds past a few
 * lines; the verdict itself is the signed enum, never read from the text.
 */
@Component({
  selector: 'tc-verdict-list',
  imports: [Chip, LocalTimePipe, NgTemplateOutlet, Seal, TeamGlyph, TranslocoPipe],
  templateUrl: './verdict-list.html',
  styleUrl: './gate.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-gate-block' },
})
export class VerdictList {
  readonly verdicts = input.required<readonly VerdictDto[]>();
  /** The pull request's head now: a verdict on another head is marked old. */
  readonly headSha = input.required<string>();

  protected readonly rows = computed(() => verdictRowsOf(this.verdicts()));
  protected readonly missingRoles = computed(() => {
    const given = new Set(this.rows().latest.map((verdict) => gateRoleOf(verdict.role)));
    return GATE_ROLE_ORDER.filter((role) => !given.has(role));
  });
  protected readonly showEarlier = signal(false);
  private readonly expanded = signal<ReadonlySet<string>>(new Set());

  protected readonly roleOf = gateRoleOf;
  protected readonly glyph = GATE_ROLE_GLYPH;
  protected readonly shortSha = shortShaOf;

  /** A body that folds: past `FOLD_LINES` lines or about as many characters as they hold. */
  protected isLong(body: string): boolean {
    return body.split('\n').length > FOLD_LINES || body.length > FOLD_CHARS;
  }

  protected isExpanded(id: string): boolean {
    return this.expanded().has(id);
  }

  protected toggle(id: string): void {
    const next = new Set(this.expanded());
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    this.expanded.set(next);
  }
}
