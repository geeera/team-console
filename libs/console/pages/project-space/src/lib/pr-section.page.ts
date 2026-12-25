import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  GateCard,
  GateVerdicts,
  githubPullRequestUrlOf,
  OwnerSummary,
  PrGateStore,
  PrSummaryStore,
  ReadinessCard,
  shortShaOf,
  VerdictList,
} from '@console/entities/gate';
import { itemNumberOfSegment } from '@console/entities/item';
import { ProjectsStore } from '@console/entities/project';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Button, focusAfterRender, Icon, SrOnlyOnPhone, StateBlock } from '@console/shared/ui';
import { map } from 'rxjs';

/**
 * `/p/:slug/prs/:number` (#1106, #1556 slice 1): one pull request, read-only for everyone with project access. The
 * readiness card says in the owner's words whether it can go in and what is missing; the gate's own card and the
 * verdict rows stay unchanged under «Подробности для разработчиков». The reads, the CI poll and the owner's refresh
 * are `PrGateStore`'s, so only the newest read started is ever shown. «Что изменится для вас» (slice 2) is
 * `PrSummaryStore`'s, read live from GitHub on load and «Обновить» only, apart from the card's reads.
 */
@Component({
  selector: 'tc-pr-section-page',
  imports: [
    Button,
    GateCard,
    GateVerdicts,
    Icon,
    LocalTimePipe,
    OwnerSummary,
    ReadinessCard,
    RouterLink,
    SrOnlyOnPhone,
    StateBlock,
    TranslocoPipe,
    VerdictList,
  ],
  providers: [PrGateStore, PrSummaryStore],
  templateUrl: './pr-section.page.html',
  styleUrl: './pr-section.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PrSectionPage {
  private readonly route = inject(ActivatedRoute);
  private readonly projects = inject(ProjectsStore);
  private readonly store = inject(PrGateStore);
  private readonly summaryStore = inject(PrSummaryStore);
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
  protected readonly view = this.store.view;
  protected readonly readiness = this.store.readiness;
  protected readonly refreshing = this.store.refreshing;
  protected readonly autoRefreshOver = this.store.autoRefreshOver;
  protected readonly summary = this.summaryStore.state;
  protected readonly summaryRetrying = this.summaryStore.retrying;
  protected readonly githubUrl = computed(() => {
    const number = this.number();
    return number === null ? null : githubPullRequestUrlOf(this.project()?.repo ?? null, number);
  });
  protected readonly shortSha = shortShaOf;

  /**
   * The base and commit the page names: the gate's whenever it answered, since it judged GitHub's live pull request
   * and the mirror can lag behind it (a retargeted base, a new head); the mirror's only when the gate could not be read.
   */
  protected readonly judged = computed((): { readonly sha: string; readonly base: string } | null => {
    const view = this.view();
    if (view?.gate.state === 'ok') {
      return { sha: view.gate.value.head_sha, base: view.gate.value.base };
    }
    return view?.pr.state === 'ok' ? { sha: view.pr.value.headSha, base: view.pr.value.baseRef } : null;
  });
  /**
   * Which verdicts the details show. Only the console tracker keeps its verdicts as the console's own rows, so only
   * there may an empty list say there are none; otherwise the gate's read of them is shown, and when the gate could not
   * be read, whatever rows exist and nothing when there are none.
   */
  protected readonly verdictsShown = computed((): 'gate' | 'rows' | 'error' | 'nothing' => {
    const view = this.view();
    if (view === null) {
      return 'nothing';
    }
    if (view.gate.state === 'ok' && view.gate.value.source !== 'console') {
      return 'gate';
    }
    if (view.verdicts.state === 'failed') {
      return 'error';
    }
    return view.gate.state === 'ok' || view.verdicts.value.verdicts.length > 0 ? 'rows' : 'nothing';
  });
  protected readonly base = computed(() => this.judged()?.base ?? '');
  protected readonly judgedAt = computed(() => {
    const gate = this.view()?.gate;
    return gate?.state === 'ok' ? gate.value.judged_at : null;
  });

  private readonly title = viewChild<ElementRef<HTMLElement>>('prTitle');
  private readonly card = viewChild<ReadinessCard, ElementRef<HTMLElement>>(ReadinessCard, {
    read: ElementRef,
  });
  private readonly summaryBlock = viewChild<OwnerSummary, ElementRef<HTMLElement>>(OwnerSummary, {
    read: ElementRef,
  });
  private stopWatching: (() => void) | null = null;

  constructor() {
    effect(() => {
      const slug = this.slug();
      const number = this.number();
      untracked(() => this.watch(slug, number));
    });
    inject(DestroyRef).onDestroy(() => this.stopWatching?.());
  }

  /** The header's «Обновить»: a fresh read past the Worker's cache, then focus on the PR's title (UX spec). */
  protected async refresh(): Promise<void> {
    void this.summaryStore.refresh();
    if (await this.store.refresh('refresh')) {
      focusAfterRender(() => this.title(), { injector: this.injector });
    }
  }

  /** The card's «Повторить» after a read that could not check. */
  protected async retryReadiness(): Promise<void> {
    if (await this.store.refresh('retry')) {
      focusAfterRender(() => this.statusOfCard(), { injector: this.injector, onlyIfFocusLost: true });
    }
  }

  /** The summary's «Повторить» after a failed read: that read alone, the card untouched. */
  protected async retrySummary(): Promise<void> {
    if (await this.summaryStore.retry()) {
      focusAfterRender(() => this.titleOfSummary(), { injector: this.injector, onlyIfFocusLost: true });
    }
  }

  /** The whole page could not load: start over. */
  protected retry(): void {
    this.watch(this.slug(), this.number());
  }

  private watch(slug: string | null, number: number | null): void {
    this.stopWatching?.();
    if (slug === null || number === null) {
      this.stopWatching = null;
      return;
    }
    const stopGate = this.store.watch(slug, number);
    const stopSummary = this.summaryStore.watch(slug, number);
    this.stopWatching = () => {
      stopGate();
      stopSummary();
    };
  }

  private statusOfCard(): ElementRef<HTMLElement> | null {
    return within(this.card(), '#tc-readiness-status');
  }

  private titleOfSummary(): ElementRef<HTMLElement> | null {
    return within(this.summaryBlock(), '#tc-owner-summary-title');
  }
}

function within(host: ElementRef<HTMLElement> | undefined, selector: string): ElementRef<HTMLElement> | null {
  const element = host?.nativeElement.querySelector<HTMLElement>(selector);
  return element === null || element === undefined ? null : new ElementRef(element);
}
