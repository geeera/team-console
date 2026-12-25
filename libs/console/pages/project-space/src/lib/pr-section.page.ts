import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { type PullRequestDto, type VerdictListDto } from '@shared/contracts';
import {
  GateApi,
  GateCard,
  githubPullRequestUrlOf,
  OwnerSummary,
  ownerSummaryStateOf,
  readinessOf,
  ReadinessCard,
  shortShaOf,
  VerdictList,
  type GateAnswer,
  type GateFailure,
  type GateResult,
  type OwnerSummaryState,
} from '@console/entities/gate';
import { itemNumberOfSegment } from '@console/entities/item';
import { ProjectsStore } from '@console/entities/project';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Button, focusAfterRender, Icon, PinnedColumn, SrOnlyOnPhone, StateBlock } from '@console/shared/ui';
import { startVisiblePoll, type VisiblePoll } from '@console/shared/utils';
import { map } from 'rxjs';

type Loaded<T> =
  { readonly state: 'ok'; readonly value: T } | { readonly state: 'failed'; readonly failure: GateFailure };

interface PrView {
  readonly pr: Loaded<PullRequestDto>;
  readonly gate: Loaded<GateAnswer>;
  readonly verdicts: Loaded<VerdictListDto>;
}

/** UX spec flow 2 (#1556): while CI runs the page re-reads this often while visible, for at most `CI_POLL_MAX_MS`. */
export const CI_POLL_MS = 60_000;
export const CI_POLL_MAX_MS = 20 * 60_000;

/**
 * `/p/:slug/prs/:number` (#1106, #1556 slice 1): one pull request, read-only for everyone with project access. The
 * readiness card says in the owner's words whether it can go in and what is missing; the gate's own card and the
 * verdict rows stay unchanged under «Подробности для разработчиков». The three reads stand apart, so a gate that
 * could not be read still shows the PR and its verdicts, and the card says «Не удалось проверить», never ready.
 * «Что изменится для вас» (slice 2) is a fourth read of its own, live from GitHub: on load and «Обновить» only, never
 * on the CI poll, and its failure touches neither the card nor the rest of the page.
 */
@Component({
  selector: 'tc-pr-section-page',
  imports: [
    Button,
    GateCard,
    Icon,
    LocalTimePipe,
    OwnerSummary,
    PinnedColumn,
    ReadinessCard,
    RouterLink,
    SrOnlyOnPhone,
    StateBlock,
    TranslocoPipe,
    VerdictList,
  ],
  templateUrl: './pr-section.page.html',
  styleUrl: './pr-section.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PrSectionPage {
  private readonly route = inject(ActivatedRoute);
  private readonly projects = inject(ProjectsStore);
  private readonly api = inject(GateApi);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  private readonly slug = toSignal(
    (this.route.parent ?? this.route).paramMap.pipe(map((params) => params.get('slug'))),
    { initialValue: null },
  );
  protected readonly number = toSignal(
    this.route.paramMap.pipe(map((params) => itemNumberOfSegment(params.get('number')))),
    { initialValue: null },
  );
  protected readonly project = computed(() => {
    const slug = this.slug();
    return slug === null ? undefined : this.projects.bySlug(slug);
  });
  protected readonly view = signal<PrView | null>(null);
  protected readonly githubUrl = computed(() => {
    const number = this.number();
    return number === null ? null : githubPullRequestUrlOf(this.project()?.repo ?? null, number);
  });
  protected readonly shortSha = shortShaOf;

  /** `null` until the first answer; a failed or malformed gate read is `unchecked`, never ready. */
  protected readonly readiness = computed(() => {
    const view = this.view();
    if (view === null || view.pr.state === 'failed') {
      return null;
    }
    return readinessOf(view.gate.state === 'ok' ? view.gate.value : null, view.pr.value.state);
  });
  protected readonly base = computed(() => {
    const pr = this.view()?.pr;
    return pr?.state === 'ok' ? pr.value.baseRef : '';
  });
  /**
   * The commit the details name: the one the gate judged whenever there is a judgement, since the gate reads GitHub
   * live and the mirror's head can lag behind it; the mirror's only when the gate could not be read.
   */
  protected readonly headLine = computed((): { readonly sha: string; readonly base: string } | null => {
    const view = this.view();
    if (view?.gate.state === 'ok') {
      return { sha: view.gate.value.head_sha, base: view.gate.value.base };
    }
    return view?.pr.state === 'ok' ? { sha: view.pr.value.headSha, base: view.pr.value.baseRef } : null;
  });
  protected readonly judgedAt = computed(() => {
    const gate = this.view()?.gate;
    return gate?.state === 'ok' ? gate.value.judged_at : null;
  });
  /**
   * The author's words for the owner; `null` hides the block, for an API that predates the read (404 on its path),
   * so an older Worker never breaks the page.
   */
  protected readonly summary = signal<OwnerSummaryState | null>({ kind: 'loading' });
  protected readonly summaryRetrying = signal(false);
  /** «Обновить» or «Повторить» is on its way; the page keeps what it shows meanwhile. */
  protected readonly refreshing = signal<'refresh' | 'retry' | null>(null);
  protected readonly autoRefreshOver = signal(false);

  private readonly title = viewChild<ElementRef<HTMLElement>>('prTitle');
  private readonly card = viewChild<ReadinessCard, ElementRef<HTMLElement>>(ReadinessCard, {
    read: ElementRef,
  });
  private poll: VisiblePoll | null = null;
  private ciSince: number | null = null;

  constructor() {
    effect(() => {
      const slug = this.slug();
      const number = this.number();
      if (slug !== null && number !== null) {
        untracked(() => void this.load(slug, number));
      }
    });
    inject(DestroyRef).onDestroy(() => this.poll?.stop());
  }

  /** The header's «Обновить»: a fresh read past the Worker's cache, then focus on the PR's title (UX spec). */
  protected refresh(): void {
    void this.reread('refresh');
  }

  /** The card's «Повторить» after a read that could not check. */
  protected retryReadiness(): void {
    void this.reread('retry');
  }

  /** The summary's «Повторить» after a failed read: that read alone, the card untouched. */
  protected retrySummary(): void {
    void this.rereadSummary();
  }

  private async rereadSummary(): Promise<void> {
    const slug = this.slug();
    const number = this.number();
    if (slug === null || number === null || this.summaryRetrying()) {
      return;
    }
    this.summaryRetrying.set(true);
    await this.readSummary(slug, number);
    this.summaryRetrying.set(false);
  }

  /** The whole page could not load: start over. */
  protected retry(): void {
    const slug = this.slug();
    const number = this.number();
    if (slug !== null && number !== null) {
      void this.load(slug, number);
    }
  }

  private async load(slug: string, number: number): Promise<void> {
    this.view.set(null);
    this.ciSince = null;
    this.autoRefreshOver.set(false);
    this.summary.set({ kind: 'loading' });
    void this.readSummary(slug, number);
    const view = await this.read(slug, number, false);
    if (view !== null) {
      this.show(view);
    }
  }

  /** Shows the answer unless a later navigation owns the page by then; a failed read keeps no stale text. */
  private async readSummary(slug: string, number: number): Promise<void> {
    const result = await this.api.pullRequestSummary(slug, number);
    if (this.slug() !== slug || this.number() !== number) {
      return;
    }
    if (result.ok) {
      this.summary.set(ownerSummaryStateOf(result.value));
    } else {
      this.summary.set(result.failure.kind === 'not-found' ? null : { kind: 'failed' });
    }
  }

  private async reread(kind: 'refresh' | 'retry'): Promise<void> {
    const slug = this.slug();
    const number = this.number();
    if (slug === null || number === null || this.refreshing() !== null) {
      return;
    }
    this.refreshing.set(kind);
    const summary = kind === 'refresh' ? this.readSummary(slug, number) : Promise.resolve();
    const [view] = await Promise.all([this.read(slug, number, true), summary]);
    this.refreshing.set(null);
    if (view === null) {
      return;
    }
    // A hand refresh starts the CI wait over.
    this.ciSince = null;
    this.autoRefreshOver.set(false);
    this.show(view);
    if (kind === 'refresh') {
      focusAfterRender(() => this.title(), { injector: this.injector });
    } else {
      focusAfterRender(() => this.statusOfCard(), { injector: this.injector, onlyIfFocusLost: true });
    }
  }

  /** The three reads; `null` when a later navigation owns the view by the time they answer. */
  private async read(slug: string, number: number, fresh: boolean): Promise<PrView | null> {
    const [pr, gate, verdicts] = await Promise.all([
      this.api.pullRequest(slug, number, fresh),
      this.api.gate(slug, number, fresh),
      this.api.verdicts(slug, number),
    ]);
    if (this.slug() !== slug || this.number() !== number) {
      return null;
    }
    return { pr: loadedOf(pr), gate: loadedOf(gate), verdicts: loadedOf(verdicts) };
  }

  private show(view: PrView): void {
    this.view.set(view);
    this.followCi();
  }

  /** Re-reads every minute while CI runs and the page is visible, at most 20 minutes; then the owner refreshes. */
  private followCi(): void {
    if (this.readiness()?.kind !== 'ci-running') {
      this.ciSince = null;
      return;
    }
    this.ciSince ??= Date.now();
    if (this.poll === null) {
      this.poll = startVisiblePoll(
        this.document,
        () => this.pollOnce(),
        (visibility) => (visibility === 'visible' && this.isFollowingCi() ? CI_POLL_MS : null),
      );
    } else {
      this.poll.reschedule();
    }
  }

  private isFollowingCi(): boolean {
    if (this.ciSince === null || this.readiness()?.kind !== 'ci-running') {
      return false;
    }
    if (Date.now() - this.ciSince >= CI_POLL_MAX_MS) {
      this.autoRefreshOver.set(true);
      return false;
    }
    return true;
  }

  private async pollOnce(): Promise<void> {
    const slug = this.slug();
    const number = this.number();
    if (slug === null || number === null || this.refreshing() !== null || !this.isFollowingCi()) {
      return;
    }
    const view = await this.read(slug, number, false);
    // A polled read that failed keeps the last answer: a blip must not turn the card into «Не удалось проверить».
    if (view !== null && view.pr.state === 'ok' && view.gate.state === 'ok') {
      this.show(view);
    }
  }

  private statusOfCard(): ElementRef<HTMLElement> | null {
    const status = this.card()?.nativeElement.querySelector<HTMLElement>('#tc-readiness-status');
    return status === null || status === undefined ? null : new ElementRef(status);
  }
}

function loadedOf<T>(result: GateResult<T>): Loaded<T> {
  return result.ok ? { state: 'ok', value: result.value } : { state: 'failed', failure: result.failure };
}
