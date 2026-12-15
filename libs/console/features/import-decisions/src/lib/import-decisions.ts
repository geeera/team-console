import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { NoticesStore } from '@console/entities/notice';
import {
  localCalendarDayOf,
  LocalNumberPipe,
  LocalTimePipe,
  TranslocoPipe,
  TranslocoService,
} from '@console/shared/i18n';
import { Button, CheckRow, Chip, Icon, List, StateBlock, type ChipTone } from '@console/shared/ui';
import { decisionImportSkippedTotal } from '@shared/contracts';
import {
  rowStateOf,
  sampleLinksOf,
  skippedGroupsOf,
  stopReasonKeyOf,
  type ImportPhase,
  type ImportProjectRow,
  type ImportRowState,
  type SampleLink,
  type SkippedGroupKey,
} from './import-decisions.model';
import { DecisionImportStore } from './import-decisions.store';

const STATE_TONES: Readonly<Record<ImportRowState, ChipTone>> = {
  none: 'neutral',
  queued: 'neutral',
  reading: 'accent',
  paused: 'warning',
  done: 'success',
  stopped: 'danger',
};

/**
 * The one-time import of the owner's earlier answers from GitHub (#1327 S4, UX spec §8): what is read and skipped,
 * the projects to import, then each project's progress (read / imported / skipped; paused by GitHub's rate limit and
 * resumed on its own; stopped with a reason and «Продолжить» from the saved point), then the summary with the skipped
 * comments by reason. The runs live on the server, so the owner may leave. Owner only; the API's 403 is the backstop.
 */
@Component({
  selector: 'tc-import-decisions',
  imports: [
    Button,
    CheckRow,
    Chip,
    Icon,
    List,
    LocalNumberPipe,
    LocalTimePipe,
    RouterLink,
    StateBlock,
    TranslocoPipe,
  ],
  templateUrl: './import-decisions.html',
  styleUrl: './import-decisions.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ImportDecisions {
  protected readonly store = inject(DecisionImportStore);
  private readonly notices = inject(NoticesStore);
  private readonly transloco = inject(TranslocoService);

  protected readonly isOwner = computed(() => this.notices.status() === 'ready');
  protected readonly ownerChecked = computed(() => {
    const status = this.notices.status();
    return status !== 'idle' && status !== 'loading';
  });
  protected readonly login = computed(() => this.store.ownerLogin() ?? '—');
  /** Projects the owner unticked on the start screen; every GitHub project is ticked by default. */
  protected readonly unticked = signal<ReadonlySet<string>>(new Set());
  protected readonly now = signal(new Date());
  /** Said once per state change, never per page (UX §11). */
  protected readonly announcement = signal('');

  protected readonly startable = computed(() =>
    this.store.rows().flatMap((row) => (row.kind === 'github' && row.run === null ? [row.project.slug] : [])),
  );
  protected readonly picked = computed(() => this.startable().filter((slug) => !this.unticked().has(slug)));
  protected readonly stoppedSlugs = computed(() =>
    this.store
      .rows()
      .flatMap((row) => (row.kind === 'github' && row.run?.state === 'failed' ? [row.project.slug] : [])),
  );
  protected readonly skippedGroups = computed(() =>
    skippedGroupsOf(
      this.store.rows().flatMap((row) => (row.kind === 'github' && row.run !== null ? [row.run.stats] : [])),
    ),
  );
  protected readonly editedLinks = computed(() => sampleLinksOf(this.store.rows(), 'edited'));
  protected readonly unparsedLinks = computed(() => sampleLinksOf(this.store.rows(), 'invalid'));
  protected readonly stateTones = STATE_TONES;

  constructor() {
    void this.notices.ready();
    const destroyRef = inject(DestroyRef);
    let watching = false;
    effect(() => {
      // Owner only: a member's read would be a 403 per project.
      if (this.isOwner() && !watching) {
        watching = true;
        untracked(() => this.store.watch(destroyRef));
      }
    });
    let lastPhase: ImportPhase | null = null;
    effect(() => {
      const phase = this.store.phase();
      const ready = this.store.status() === 'ready';
      untracked(() => {
        this.now.set(new Date());
        if (ready && lastPhase !== null && phase !== lastPhase && phase === 'done') {
          this.announcement.set('decisions.import.state.done');
        }
        if (ready) {
          lastPhase = phase;
        }
      });
    });
  }

  /** The sample links a reason row discloses (§8.3): only «Изменён после публикации» and «Не разобран» have them. */
  protected linksOf(key: SkippedGroupKey): readonly SampleLink[] {
    switch (key) {
      case 'edited':
        return this.editedLinks();
      case 'unparsed':
        return this.unparsedLinks();
      default:
        return [];
    }
  }

  protected dayOf(day: string): string {
    return localCalendarDayOf(day, this.transloco.getActiveLang());
  }

  protected stateOf(row: ImportProjectRow): ImportRowState {
    return row.kind === 'github' ? rowStateOf(row.run, this.now()) : 'none';
  }

  protected skippedOf(row: ImportProjectRow): number {
    return row.kind === 'github' && row.run !== null ? decisionImportSkippedTotal(row.run.stats) : 0;
  }

  protected reasonKeyOf(row: ImportProjectRow): string {
    return stopReasonKeyOf(row.kind === 'github' ? (row.run?.error ?? null) : null);
  }

  protected isPicked(slug: string): boolean {
    return !this.unticked().has(slug);
  }

  protected setPicked(slug: string, picked: boolean): void {
    this.unticked.update((current) => {
      const next = new Set(current);
      if (picked) {
        next.delete(slug);
      } else {
        next.add(slug);
      }
      return next;
    });
  }

  protected async start(slugs: readonly string[]): Promise<void> {
    if (await this.store.start(slugs)) {
      this.announcement.set('decisions.import.state.queued');
    }
  }

  protected async stop(): Promise<void> {
    if (await this.store.stopAll()) {
      this.announcement.set('decisions.import.state.stopped');
    }
  }
}
