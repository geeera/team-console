import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  commandKeyOf,
  compactQuestionsOf,
  decisionLineOf,
  decisionNoteOf,
  DecisionText,
  hasSearchHit,
  isSuperseded,
  itemLabelOf,
  showsOptionsOpen,
  viaKeyOf,
  type DecisionLogViewer,
} from '@console/entities/decision-log';
import {
  replacementWordsOf,
  SupersedeAction,
  type SupersedeMarked,
} from '@console/features/supersede-decision';
import { OwnerQuestionsReadOnly, type ReadOnlyQuestion } from '@console/entities/question';
import { LocalDayPipe, LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Chip, Icon, Tooltip, type ChipTone } from '@console/shared/ui';
import { safeGitHubUrl } from '@console/shared/utils';
import type { DecisionLogEntryDto } from '@shared/contracts';

let nextEntryId = 0;

/** Stands where the words go in the translated link, so they can be an element of their own. */
const WORDS_SLOT = '\uE000';

const VERDICT_TONES: Readonly<Record<DecisionLogEntryDto['command'], ChipTone>> = {
  approve: 'success',
  reject: 'danger',
  go: 'accent',
  'no-go': 'warning',
  done: 'neutral',
  override: 'warning',
};

/**
 * One decision of the log (#1327 UX §4.2): an `article` labelled by its title, the title first in the DOM and the meta
 * line drawn above it. Every stored text is plain (`tc-decision-text`); a missing field drops its whole row.
 */
@Component({
  selector: 'tc-decision-entry',
  imports: [
    Chip,
    DecisionText,
    Icon,
    LocalDayPipe,
    LocalTimePipe,
    OwnerQuestionsReadOnly,
    RouterLink,
    SupersedeAction,
    Tooltip,
    TranslocoPipe,
  ],
  templateUrl: './decision-entry.html',
  styleUrl: './decision-entry.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DecisionEntry {
  readonly entry = input.required<DecisionLogEntryDto>();
  /** Lower-cased search words to mark. */
  readonly terms = input<readonly string[]>([]);
  /**
   * A member reads «Слова владельца» instead of «Ваши слова» and no «без вида» chip; while the role is `unknown`
   * neither label nor that chip is shown (#1445).
   */
  readonly viewer = input<DecisionLogViewer>('owner');
  /** The owner may mark this entry «Заменено» (#1327 S5): shown only while it is not replaced yet. */
  readonly canMark = input(false);
  readonly superseded = output<SupersedeMarked>();

  protected readonly replacementWordsOf = replacementWordsOf;
  protected readonly wordsSlot = WORDS_SLOT;
  protected readonly isReplaced = computed(() => isSuperseded(this.entry()));
  protected readonly showsMark = computed(
    () => this.canMark() && this.viewer() === 'owner' && !this.isReplaced(),
  );

  protected readonly titleId = `tc-decision-title-${String(nextEntryId++)}`;
  protected readonly itemLabel = computed(() => itemLabelOf(this.entry()));
  protected readonly commandKey = computed(() => commandKeyOf(this.entry()));
  protected readonly verdictTone = computed(() => VERDICT_TONES[this.entry().command]);
  protected readonly decisionLine = computed(() => decisionLineOf(this.entry().questions));
  protected readonly note = computed(() => decisionNoteOf(this.entry()));
  protected readonly viaKey = computed(() => viaKeyOf(this.entry()));
  /** Words that are only the command («go», «/approve») add nothing to the verdict chip: no quote (UX §4.2). */
  protected readonly hasWords = computed(() => {
    const { ownerSaid, command } = this.entry();
    const said = ownerSaid.trim().toLowerCase().replace(/^\//, '');
    return said !== '' && said !== command;
  });
  protected readonly kinds = computed(() => {
    const { categories, kind } = this.entry();
    return categories.length > 0 ? categories : kind === null ? [] : [kind];
  });
  /** The console task screen when the project is on the console tracker (a key), else GitHub, else nothing. */
  protected readonly taskLink = computed(() => {
    const { project, item } = this.entry();
    return item.key === null ? null : ['/p', project.slug, 't', String(item.number)];
  });
  /** The server gives github.com links only; the client checks the host too rather than take that on trust. */
  protected readonly githubUrl = computed(() => safeGitHubUrl(this.entry().item.url));
  protected readonly sourceUrl = computed(() => safeGitHubUrl(this.entry().sourceUrl));
  protected readonly title = computed(() => {
    const { item } = this.entry();
    return item.title.trim() === '' ? `#${String(item.number)}` : item.title;
  });
  protected readonly compact = computed(() => compactQuestionsOf(this.entry().questions ?? []));
  protected readonly optionsOpen = computed(() => showsOptionsOpen(this.entry().questions ?? []));
  protected readonly allOptions = computed((): readonly ReadOnlyQuestion[] =>
    (this.entry().questions ?? []).map((question) => ({
      number: question.number,
      text: question.text,
      options: question.options.map((option) => ({
        letter: option.letter,
        text: option.text,
        recommended: option.letter === question.recommended,
        chosen: option.letter === question.chosen,
      })),
    })),
  );
  /** A hit inside the collapsed options opens them (UX §5.1). */
  protected readonly optionsHaveHit = computed(() => {
    const terms = this.terms();
    return (
      terms.length > 0 &&
      (this.entry().questions ?? []).some((question) =>
        question.options.some((option) => hasSearchHit(option.text, terms)),
      )
    );
  });
}
