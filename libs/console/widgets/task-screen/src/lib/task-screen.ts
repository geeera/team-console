import { LiveAnnouncer } from '@angular/cdk/a11y';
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
  output,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  AttachmentFiles,
  AttachmentLimits,
  AttachmentsApi,
  deletedByOwner,
} from '@console/entities/attachment';
import {
  githubNumberOf,
  githubSourceUrlOf,
  historyOf,
  isClosedAsNotNeeded,
  ItemsApi,
  TrackerFailureBlock,
  type FailedWrite,
  type HistoryEntry,
} from '@console/entities/item';
import { heldOf, JobHeldLine, JobsApi, LIMITS_PAGE_ROUTE, runnerLabelOf } from '@console/entities/job';
import { RunnersStore } from '@console/entities/runner';
import { costBreakdownOf, costTextOf, ProjectCostApi } from '@console/entities/analytics';
import { SprintTierIcon } from '@console/entities/sprint';
import { glyphOfRole } from '@console/entities/team-graph';
import { AttachmentViewer } from '@console/features/attachment-viewer';
import { ItemComment } from '@console/features/comment-item';
import { ItemEdit, ItemFieldPicker, ItemReopen } from '@console/features/edit-item';
import { ItemSprintPicker } from '@console/features/move-item';
import { NetworkStatus } from '@console/shared/api';
import {
  LocalDayPipe,
  LocalTimePipe,
  localUsdOf,
  pluralKeyOf,
  TranslocoPipe,
  TranslocoService,
} from '@console/shared/i18n';
import { Button, Chip, Icon, IconButton, Ledger, LedgerRow, TeamGlyph } from '@console/shared/ui';
import {
  currentSprintOf,
  type AskDto,
  type AttachmentDto,
  type AttachmentListDto,
  type ItemDto,
  type JobDto,
  type ProjectCostDto,
  type TrackerSprintDto,
} from '@shared/contracts';
import { assigneeOf } from './task-assignee';
import { decisionItemOf, TaskDecision } from './task-decision';
import { TaskHistory, type OpenedFile } from './task-history';
import { TaskNames } from './task-names';
import { TaskState, type TaskLoadState } from './task-state';

export type TaskScreenPresentation = 'pane' | 'page';

type LoadState = TaskLoadState | 'ready';

/** The project's newest jobs the «Исполнитель» row reads (the API's page maximum): the live ones and recent history. */
export const ASSIGNEE_JOBS_LIMIT = 100;

/**
 * The task screen (#409 §2.1, §3, §5): `/p/:slug/t/:n`, a pane beside the board on a Mac and a page on the iPhone.
 * Title (an h2 under the project's h1, focused on open) with Edit; the field ledger with Status ▾ and Kind ▾ (pick saves), sprint, queue,
 * tier, labels, who works it (#1259), author and the old GitHub link; Details; History (events and comments, oldest first, newest last)
 * and the comment box. Offline after load it keeps what it showed with a stale note, and every write control says
 * why it is off. A failed write is a block at the top with Try again (same idempotency key).
 * Files (#1555) show under Details and in the comments they came with, only where the project has them on.
 */
@Component({
  selector: 'tc-task-screen',
  imports: [
    AttachmentFiles,
    Button,
    Chip,
    Icon,
    IconButton,
    ItemComment,
    ItemEdit,
    ItemFieldPicker,
    ItemReopen,
    ItemSprintPicker,
    JobHeldLine,
    Ledger,
    LedgerRow,
    LocalDayPipe,
    LocalTimePipe,
    RouterLink,
    SprintTierIcon,
    TaskDecision,
    TaskHistory,
    TaskState,
    TeamGlyph,
    TrackerFailureBlock,
    TranslocoPipe,
  ],
  templateUrl: './task-screen.html',
  styleUrl: './task-screen.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-task-screen',
    '[class.tc-task-screen--pane]': 'presentation() === "pane"',
    '[attr.aria-label]': 'presentation() === "pane" ? paneLabel() : null',
    '[attr.role]': 'presentation() === "pane" ? "region" : null',
    'data-testid': 'task-screen',
  },
})
export class TaskScreen {
  private readonly api = inject(ItemsApi);
  private readonly jobsApi = inject(JobsApi);
  private readonly costApi = inject(ProjectCostApi);
  private readonly attachmentsApi = inject(AttachmentsApi);
  private readonly limits = inject(AttachmentLimits);
  private readonly viewer = inject(AttachmentViewer);
  private readonly network = inject(NetworkStatus);
  private readonly transloco = inject(TranslocoService);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly runners = inject(RunnersStore);

  readonly slug = input.required<string>();
  readonly number = input.required<number>();
  readonly projectName = input.required<string>();
  readonly presentation = input<TaskScreenPresentation>('page');
  /** The caller owns the project's account (#1326): only then is the cost read at all; a member never asks. */
  readonly ownsAccount = input(false);
  /** Back (the page) or Close (the pane). */
  readonly closed = output<void>();

  protected readonly state = signal<LoadState>('loading');
  protected readonly item = signal<ItemDto | null>(null);
  protected readonly history = signal<readonly HistoryEntry[]>([]);
  protected readonly sprints = signal<readonly TrackerSprintDto[]>([]);
  protected readonly asks = signal<readonly AskDto[]>([]);
  protected readonly jobs = signal<readonly JobDto[]>([]);
  /** The task's cost (#1326): read for the account owner alone; a failed read leaves the row out. */
  protected readonly cost = signal<ProjectCostDto | null>(null);
  /** Every file of the task and its comments with where each sits; `null` while files are off or the list is unknown. */
  private readonly attachments = signal<AttachmentListDto | null>(null);
  protected readonly itemFiles = computed(() => this.filesAt(null));
  protected readonly filesByComment = computed(() => {
    const comments = new Set(this.attachments()?.placements.flatMap(({ commentId }) => commentId ?? []));
    return new Map([...comments].map((id) => [id, this.filesAt(id)] as const));
  });
  protected readonly loadedAt = signal<string | null>(null);
  protected readonly isEditing = signal(false);
  protected readonly failedWrite = signal<FailedWrite | null>(null);

  protected readonly names = new TaskNames(this.transloco, () => this.sprints());
  protected readonly glyphOf = glyphOfRole;
  /** The «Исполнитель» row (#1259): the role on the task now, else the last one; derived, never stored. */
  protected readonly assignee = computed(() => assigneeOf(this.number(), this.jobs(), this.history()));
  /** #1326 UX §6.2.4: why the task's queued job waits, the oldest held one first (it is claimed first). */
  protected readonly held = computed(() => {
    const own = this.jobs().filter((job) => job.items.includes(this.number()));
    const holds = own.flatMap((job) => {
      const held = heldOf(job);
      return held === null ? [] : [held];
    });
    return holds.at(-1) ?? null;
  });
  protected readonly heldRunnerName = computed(() => {
    const runnerId = this.held()?.runnerId ?? null;
    return runnerId === null
      ? ''
      : runnerLabelOf(runnerId, new Map(this.runners.runners().map((runner) => [runner.id, runner.name])));
  });
  protected readonly limitsLink = LIMITS_PAGE_ROUTE;
  /** "Today" for the held line is the moment the jobs were read, not a ticking clock. */
  protected readonly loadedMs = computed(() => {
    const at = this.loadedAt();
    return at === null ? Date.now() : Date.parse(at);
  });
  protected readonly loadState = computed<TaskLoadState | null>(() => {
    const state = this.state();
    return state === 'ready' ? null : state;
  });
  protected readonly key = computed(() => this.item()?.key ?? `#${String(this.number())}`);
  protected readonly paneLabel = computed(() =>
    this.transloco.translate('item.paneLabel', { key: this.key() }),
  );
  /** Why a write control is off right now; the stale note carries the same reason under `tc-task-off`. */
  protected readonly off = computed(() =>
    this.network.online() ? null : this.transloco.translate('item.offlineReason'),
  );
  /** A decision waits on the task: the comment box then points at Approve / Reject. */
  protected readonly isDecisionWaiting = computed(() => {
    const item = this.item();
    return (
      item !== null &&
      decisionItemOf({ slug: this.slug(), name: this.projectName() }, item, this.asks()) !== null
    );
  });
  protected readonly isClosed = computed(() => {
    const item = this.item();
    return item !== null && isClosedAsNotNeeded(item);
  });
  protected readonly currentSprint = computed(() => currentSprintOf(this.sprints()));
  protected readonly sprintLabel = computed(() => {
    const item = this.item();
    if (item === null || item.sprint === null) {
      return this.transloco.translate('item.noSprint');
    }
    const sprint = this.sprints().find((entry) => entry.number === item.sprint);
    const title = sprint?.title ?? `Sprint ${String(item.sprint).padStart(2, '0')}`;
    return this.currentSprint()?.number === item.sprint
      ? this.transloco.translate('item.sprintCurrent', { sprint: title })
      : title;
  });
  /** "{pos} of {total} in {lane}" as the Worker computed it on this read (#456); `null` off the board. */
  protected readonly queue = computed(() => this.item()?.queue ?? null);
  protected readonly githubUrl = computed(() => {
    const item = this.item();
    return item === null ? null : githubSourceUrlOf(item);
  });
  protected readonly githubNumber = computed(() => {
    const item = this.item();
    return item === null ? null : githubNumberOf(item);
  });

  constructor() {
    effect(() => {
      const slug = this.slug();
      const number = this.number();
      untracked(() => void this.load(slug, number, true));
    });
    effect(() => {
      if (this.ownsAccount() && untracked(() => this.state()) === 'ready') {
        untracked(() => void this.loadCost(this.slug(), this.number()));
      }
    });
  }

  /** Reads the task and everything around it; `focus` moves focus to the title once it shows (open, Refresh). */
  async load(slug = this.slug(), number = this.number(), focus = false): Promise<void> {
    this.state.set('loading');
    this.failedWrite.set(null);
    this.isEditing.set(false);
    this.attachments.set(null);
    if (!Number.isSafeInteger(number) || number < 1) {
      this.item.set(null);
      this.state.set('not-found');
      return;
    }
    const [read, sprints] = await Promise.all([this.api.item(slug, number), this.api.sprints(slug)]);
    if (slug !== this.slug() || number !== this.number()) {
      return;
    }
    if (!read.ok) {
      this.item.set(null);
      this.state.set(read.reason === 'session-expired' ? 'error' : read.reason);
      if (focus) {
        this.focusAfterRender('[data-focus="task-title"]');
      }
      return;
    }
    this.item.set(read.value);
    this.sprints.set(sprints.ok ? sprints.value : []);
    this.loadedAt.set(new Date().toISOString());
    this.state.set('ready');
    if (focus) {
      this.focusAfterRender('[data-focus="task-title"]');
    }
    await this.loadHistory();
  }

  private async loadHistory(): Promise<void> {
    const slug = this.slug();
    const number = this.number();
    const [events, comments, decisions, asks, jobs] = await Promise.all([
      this.api.events(slug, number),
      this.api.comments(slug, number),
      this.api.decisions(slug, number),
      this.api.asks(slug, number),
      this.jobsApi.list(slug, ASSIGNEE_JOBS_LIMIT),
    ]);
    void this.loadCost(slug, number);
    void this.loadFiles(slug, number);
    this.asks.set(asks.ok ? asks.value : []);
    // A failed jobs read leaves the row to History alone: it names the last role, never a wrong current one.
    this.jobs.set(jobs.ok ? jobs.value.jobs : []);
    if (events.ok && comments.ok) {
      this.history.set(historyOf(events.value, comments.value, decisions.ok ? decisions.value : []));
    }
  }

  /** «12,40 $», «8,20 $ пока · работа идёт» or «не меньше 5,10 $ — у 2 запусков нет данных о стоимости». */
  private async loadCost(slug: string, number: number): Promise<void> {
    if (!this.ownsAccount()) {
      this.cost.set(null);
      return;
    }
    const cost = await this.costApi.get(slug, { kind: 'item', item: number });
    if (slug === this.slug() && number === this.number()) {
      this.cost.set(cost.ok ? cost.value : null);
    }
  }

  /** Nothing is asked where files are off. A failed read keeps what the screen already shows of the same task. */
  private async loadFiles(slug: string, number: number): Promise<void> {
    if ((await this.limits.load(slug)) === null) {
      return;
    }
    const files = await this.attachmentsApi.ofItem(slug, number);
    if (files.ok && slug === this.slug() && number === this.number()) {
      this.attachments.set(files.value);
    }
  }

  /** The files sent with one comment, or with the task itself (`null`), in the order the server gives. */
  private filesAt(commentId: number | null): readonly AttachmentDto[] {
    const list = this.attachments();
    if (list === null) {
      return [];
    }
    const byId = new Map(list.attachments.map((file) => [file.id, file]));
    return list.placements
      .filter((placement) => placement.commentId === commentId)
      .flatMap(({ attachmentId }) => byId.get(attachmentId) ?? []);
  }

  protected openFile({ opened, files }: OpenedFile): void {
    void this.viewer.open(
      {
        slug: this.slug(),
        files,
        start: opened.id,
        canRemove: this.ownsAccount(),
        onRemoved: (removed) => this.onFileRemoved(removed),
        returnFocus: opened.returnFocus,
      },
      this.injector,
    );
  }

  /** The server has deleted it already; the line says so without another read. */
  protected onFileRemoved(id: string): void {
    const now = new Date();
    this.attachments.update((list) =>
      list === null
        ? null
        : {
            ...list,
            attachments: list.attachments.map((file) => (file.id === id ? deletedByOwner(file, now) : file)),
          },
    );
  }

  protected costText(cost: ProjectCostDto): string {
    return costTextOf(cost, this.transloco.getActiveLang(), (key, params) =>
      this.transloco.translate(key, params),
    );
  }

  protected costBreakdown(cost: ProjectCostDto): string {
    return costBreakdownOf(cost, this.transloco.getActiveLang(), (key, params) =>
      this.transloco.translate(key, params),
    );
  }

  protected startEdit(): void {
    if (this.off() !== null) {
      return;
    }
    this.failedWrite.set(null);
    this.isEditing.set(true);
  }

  protected onSaved(item: ItemDto): void {
    this.isEditing.set(false);
    this.applyChange(item);
    this.focusAfterRender('[data-focus="task-title"]');
    void this.announcer.announce(this.transloco.translate('item.saved'), 'polite');
  }

  protected onEditClosed(): void {
    this.isEditing.set(false);
    this.focusAfterRender('[data-testid="item-edit"]');
  }

  /** A write landed: show the item as the server answered (its queue included) and read History again for its new line. */
  protected applyChange(item: ItemDto): void {
    this.failedWrite.set(null);
    this.item.set(item);
    void this.loadHistory();
  }

  /** A decision was recorded: read the task again in place, so the receipt keeps focus. */
  protected async onDecided(): Promise<void> {
    const read = await this.api.item(this.slug(), this.number());
    if (read.ok) {
      this.applyChange(read.value);
    }
  }

  protected onCommented(): void {
    this.failedWrite.set(null);
    void this.loadHistory();
  }

  protected onFailed(failed: FailedWrite): void {
    this.failedWrite.set(failed);
  }

  protected async retryWrite(): Promise<void> {
    const failed = this.failedWrite();
    if (failed !== null) {
      this.failedWrite.set(null);
      await failed.retry();
    }
  }

  protected close(): void {
    this.closed.emit();
  }

  private focusAfterRender(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
}
