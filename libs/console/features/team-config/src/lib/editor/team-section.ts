import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { Icon } from '@console/shared/ui';

/** The section's element id: the target of its section index entry. */
export function teamSectionIdOf(name: string): string {
  return `tc-team-${name}`;
}

/**
 * One section card of Settings › Team (#688): a `section` with its `h2`. A `foldable` section's heading is a
 * disclosure button that still shows the section's value when folded ("API key", "$200 a month"), so the page reads
 * as a short list of lines. Since #1423 S4a (D6) the page folds its sections on every width, not only on the phone
 * as the owner's first answer on the design (2026-11-17) had it; a section without `foldable` is always shown.
 * `open` defaults to true, but the page starts Access, Limits and Rules folded.
 */
@Component({
  selector: 'tc-team-section',
  imports: [Icon],
  template: `
    <h2 class="team-section__title" [id]="headingId()">
      @if (foldable()) {
        <button
          type="button"
          class="team-section__toggle"
          [attr.aria-expanded]="open() ? 'true' : 'false'"
          [attr.aria-controls]="bodyId()"
          [attr.data-testid]="'section-toggle-' + name()"
          (click)="open.set(!open())"
        >
          <span class="team-section__words">
            <span>{{ title() }}</span>
            @if (!open() && summary() !== '') {
              <span class="team-section__summary">{{ summary() }}</span>
            }
          </span>
          <tc-icon [name]="open() ? 'chevron-down' : 'chevron-right'" size="sm" />
        </button>
      } @else {
        {{ title() }}
      }
    </h2>
    <div class="team-section__body" [id]="bodyId()" [hidden]="foldable() && !open()">
      <ng-content />
    </div>
  `,
  styleUrl: './team-section.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'team-section',
    '[id]': 'sectionId()',
    '[attr.aria-labelledby]': 'headingId()',
    '[attr.data-testid]': '"section-" + name()',
    '[attr.aria-busy]': 'busy() ? "true" : null',
  },
})
export class TeamSection {
  readonly name = input.required<string>();
  readonly title = input.required<string>();
  /** The section's value in one line, shown while folded. */
  readonly summary = input('');
  readonly foldable = input(false, { transform: booleanAttribute });
  readonly open = model(true);
  readonly busy = input(false);

  protected readonly sectionId = computed(() => teamSectionIdOf(this.name()));
  protected readonly headingId = computed(() => `tc-team-section-${this.name()}`);
  protected readonly bodyId = computed(() => `tc-team-section-${this.name()}-body`);
}
