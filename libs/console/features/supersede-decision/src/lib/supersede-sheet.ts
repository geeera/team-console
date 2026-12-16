import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  commandKeyOf,
  decisionLineOf,
  DecisionLogApi,
  decisionLogFailureOf,
  itemLabelOf,
  type DecisionLogFailure,
} from '@console/entities/decision-log';
import { LocalDayPipe, TranslocoPipe } from '@console/shared/i18n';
import {
  Button,
  Callout,
  Choice,
  ChoiceGroup,
  DIALOG_DATA,
  DialogRef,
  Field,
  Icon,
  SearchField,
  SheetFooter,
} from '@console/shared/ui';
import { DECISION_LOG_PAGE_MAX, type DecisionLogEntryDto, type DecisionLogRef } from '@shared/contracts';
import {
  candidateCount,
  isRetryable,
  matchingCandidates,
  supersedeCandidatesOf,
  supersedeFailureOf,
  type SupersedeCandidates,
  type SupersedeFailure,
} from './supersede-decision.model';

/** The confirm text's id: the sheet's `aria-describedby`. */
export const SUPERSEDE_CONFIRM_ID = 'tc-supersede-confirm';

/** Pages of the project's log read for candidates, newest first: later decisions are at the top. */
const CANDIDATE_PAGES_MAX = 4;

export interface SupersedeSheetData {
  /** The earlier decision the owner marks as replaced. */
  readonly decision: DecisionLogEntryDto;
}

/**
 * What the sheet closed with: the stored pair; `stale` when the entry turned out marked already (the list behind
 * re-reads); `undefined` when nothing happened.
 */
export type SupersedeSheetResult =
  | { readonly kind: 'marked'; readonly earlier: DecisionLogRef; readonly later: DecisionLogRef }
  | { readonly kind: 'stale' };

function refOf(entry: DecisionLogEntryDto): DecisionLogRef {
  return { id: entry.id, decidedAt: entry.decidedAt, ownerSaid: entry.ownerSaid };
}

type Phase = 'loading' | 'ready' | 'load-failed';

/**
 * «Каким решением заменено?» (#1327 S5, UX §7.2), the content of a kit `Sheet`: the later decisions of the same
 * project as native radios, the same task's first; nothing preselected; the confirm text says the mark cannot be
 * taken back. Only «Отметить» writes, once per pick: a retry after an unknown outcome sends the same
 * `Idempotency-Key`, so the mark is stored once. Cancel, Esc, the scrim and back write nothing.
 */
@Component({
  selector: 'tc-supersede-sheet',
  imports: [
    Button,
    Callout,
    Choice,
    ChoiceGroup,
    Field,
    FormsModule,
    Icon,
    LocalDayPipe,
    RouterLink,
    SearchField,
    SheetFooter,
    TranslocoPipe,
  ],
  templateUrl: './supersede-sheet.html',
  styleUrl: './supersede-sheet.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SupersedeSheet {
  protected readonly data = inject<SupersedeSheetData>(DIALOG_DATA);
  private readonly ref = inject<DialogRef<SupersedeSheetResult>>(DialogRef);
  private readonly api = inject(DecisionLogApi);

  protected readonly confirmId = SUPERSEDE_CONFIRM_ID;
  protected readonly phase = signal<Phase>('loading');
  private readonly all = signal<SupersedeCandidates>({ sameItem: [], others: [] });
  protected readonly query = signal('');
  protected readonly shown = computed(() => matchingCandidates(this.all(), this.query()));
  protected readonly hasCandidates = computed(() => candidateCount(this.all()) > 0);
  protected readonly hasShown = computed(() => candidateCount(this.shown()) > 0);
  protected readonly picked = signal<number | null>(null);
  protected readonly isSending = signal(false);
  protected readonly failure = signal<SupersedeFailure | null>(null);
  protected readonly loadFailure = signal<DecisionLogFailure | null>(null);
  /** The sheet ends in a state with only «Закрыть»: nothing to pick, or the entry is marked already. */
  protected readonly isFinal = computed(
    () =>
      (this.phase() === 'ready' && !this.hasCandidates()) ||
      this.failure()?.kind === 'exists' ||
      this.failure()?.kind === 'forbidden' ||
      this.failure()?.kind === 'not-found',
  );
  protected readonly canRetry = computed(() => {
    const failure = this.failure();
    return failure !== null && isRetryable(failure) && this.picked() !== null;
  });
  /** One key per picked entry for the sheet's life: «Повторить» never stores a mark twice. */
  private readonly keys = new Map<number, string>();

  constructor() {
    void this.loadCandidates();
  }

  protected commandKey(entry: DecisionLogEntryDto): string {
    return commandKeyOf(entry);
  }

  protected decisionLine(entry: DecisionLogEntryDto): ReturnType<typeof decisionLineOf> {
    return decisionLineOf(entry.questions);
  }

  protected itemLabel(entry: DecisionLogEntryDto): string {
    return itemLabelOf(entry);
  }

  protected titleOf(entry: DecisionLogEntryDto): string {
    return entry.item.title.trim();
  }

  protected wordsOf(entry: DecisionLogEntryDto): string {
    return entry.ownerSaid.trim();
  }

  protected async loadCandidates(): Promise<void> {
    this.phase.set('loading');
    const { decision } = this.data;
    const entries: DecisionLogEntryDto[] = [];
    try {
      let after: string | null = null;
      for (let page = 0; page < CANDIDATE_PAGES_MAX; page += 1) {
        const params: Record<string, string> = {
          project: decision.project.slug,
          limit: String(DECISION_LOG_PAGE_MAX),
        };
        if (after !== null) {
          params['after'] = after;
        }
        const read = await this.api.list(params);
        entries.push(...read.decisions);
        const oldest = read.decisions.at(-1);
        // Newest first: once a page reaches the decision's own time, nothing older can replace it.
        if (
          read.next === null ||
          oldest === undefined ||
          Date.parse(oldest.decidedAt) <= Date.parse(decision.decidedAt)
        ) {
          break;
        }
        after = read.next;
      }
    } catch (error: unknown) {
      // Classifies an HTTP failure; anything else is a programming error and is rethrown.
      this.loadFailure.set(decisionLogFailureOf(error));
      this.phase.set('load-failed');
      return;
    }
    this.all.set(supersedeCandidatesOf(decision, entries));
    this.phase.set('ready');
  }

  protected pick(id: number): void {
    if (this.isSending()) {
      return;
    }
    this.picked.set(id);
    if (this.failure()?.kind === 'not-later') {
      this.failure.set(null);
    }
  }

  protected onSearch(value: string): void {
    this.query.set(value);
  }

  /** «Отметить»: refused while nothing is picked (the button is `aria-disabled`, the hint says why). */
  protected async submit(): Promise<void> {
    const later = this.picked();
    if (later === null || this.isSending()) {
      return;
    }
    const entry = [...this.all().sameItem, ...this.all().others].find((row) => row.id === later);
    if (entry === undefined) {
      return;
    }
    const key = this.keys.get(later) ?? crypto.randomUUID();
    this.keys.set(later, key);
    this.isSending.set(true);
    this.failure.set(null);
    try {
      await this.api.supersede(this.data.decision.id, later, key);
      this.ref.close({
        kind: 'marked',
        earlier: refOf(this.data.decision),
        later: refOf(entry),
      });
    } catch (error: unknown) {
      const failure = supersedeFailureOf(error);
      this.failure.set(failure);
      if (failure.kind === 'not-later') {
        this.picked.set(null);
      }
    } finally {
      this.isSending.set(false);
    }
  }

  protected close(): void {
    if (this.isSending()) {
      return;
    }
    const kind = this.failure()?.kind;
    this.ref.close(kind === 'exists' || kind === 'not-found' ? { kind: 'stale' } : undefined);
  }
}
