import {
  afterEveryRender,
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { projectQuestionsRouteOf } from '@console/entities/project';
import {
  isMovingPhase,
  TeamGraphStore,
  teamGraphFixture,
  teamGraphViewOf,
  type TeamGraphEdge,
  type TeamGraphNodeId,
  type TeamGraphRunState,
  type TeamGraphView,
} from '@console/entities/team-graph';
import { TeamConfigClient } from '@console/features/team-config';
import { LocalTimePipe, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import {
  Banner,
  Button,
  Callout,
  Icon,
  isPhoneSignal,
  Sheet,
  StateBlock,
  type DialogRef,
} from '@console/shared/ui';
import type { ResolvedTeamConfigDto } from '@shared/contracts';
import { TeamGraphCanvas } from './canvas/team-graph-canvas';
import { edgePathOf, type Box, type EdgePath } from './edge-path';
import {
  TeamGraphDetailsSheet,
  type TeamGraphDetailsSheetData,
  type TeamGraphDetailsState,
} from './details/team-graph-details-sheet';
import { selectionKeyOf, TeamGraphDetails, type TeamGraphSelection } from './details/team-graph-details';
import { TeamGraphEdges } from './edges/team-graph-edges';
import { TeamGraphHelpers } from './helpers/team-graph-helpers';
import { TeamGraphHero } from './hero/team-graph-hero';
import { TeamGraphNode } from './node/team-graph-node';
import { nodeLabelOf, nodeNameKeyOf, roleNameKeyOf } from './team-graph-words';

/** How long the «Влито» stamp stays on «Слияние» after a merge is seen. */
export const STAMP_MS = 1800;

const GATES: readonly TeamGraphNodeId[] = ['qa', 'review', 'security'];
const SKELETON_RUN: TeamGraphRunState = { phase: 'never', step: 0, maxSteps: 0, waitsForOwner: false };
/** The shape is known before any data (G0): the same nodes, empty, so nothing jumps when the first read lands. */
const SKELETON: TeamGraphView = teamGraphViewOf({
  graph: teamGraphFixture(),
  config: null,
  run: SKELETON_RUN,
});

/**
 * The team as a live graph (#781 S3, UX spec and the approved «Пульт» design): the stages in flow order as HTML
 * buttons over one decorative SVG of edges, on Пульт's night screen in both themes. Reads `GET …/team/graph` through
 * its own store (polled while visible) and the team config once per visit; the run's phase comes from the run view
 * that hosts it. A node opens its details beside the graph on a Mac and as a sheet on the iPhone.
 *
 * Keyboard (WAI-ARIA APG roving tabindex): the graph is one Tab stop; arrows move through the stages in flow order,
 * Home and End go to the ends, Enter or Space opens the details and Escape or «Закрыть» returns focus to the node.
 */
@Component({
  selector: 'tc-team-graph',
  imports: [
    Banner,
    Button,
    Callout,
    Icon,
    LocalTimePipe,
    RouterLink,
    StateBlock,
    TeamGraphCanvas,
    TeamGraphDetails,
    TeamGraphEdges,
    TeamGraphHelpers,
    TeamGraphHero,
    TeamGraphNode,
    TranslocoPipe,
  ],
  providers: [TeamGraphStore],
  templateUrl: './team-graph.html',
  styleUrl: './team-graph.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tg',
    '[class.tg--phone]': 'isPhone()',
    '[class.tg--panel]': 'isPanelOpen()',
    '(keydown.escape)': 'onEscape($event)',
  },
})
export class TeamGraph {
  protected readonly store = inject(TeamGraphStore);
  private readonly configClient = inject(TeamConfigClient);
  private readonly transloco = inject(TranslocoService);
  private readonly sheet = inject(Sheet);
  private readonly injector = inject(Injector);
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  readonly slug = input.required<string>();
  /** The run as the run view reads it; `null` until its first read. */
  readonly run = input<TeamGraphRunState | null>(null);
  readonly startedAt = input<string | null>(null);
  /** The owner: «Настроить» links. A member reads the same graph without them. */
  readonly canManage = input(false);
  /** The run view already says its read is stale: the graph does not say it twice. */
  readonly isRunStale = input(false);

  protected readonly isPhone = isPhoneSignal();
  private readonly graphElement = viewChild<ElementRef<HTMLElement>>('graph');

  protected readonly config = signal<ResolvedTeamConfigDto | null>(null);
  protected readonly selection = signal<TeamGraphSelection | null>(null);
  private readonly focusedNode = signal<TeamGraphNodeId>('you');
  protected readonly edgePaths = signal<readonly EdgePath[]>([]);
  protected readonly isStamping = signal(false);
  private readonly layoutTick = signal(0);
  private sheetRef: DialogRef<unknown> | null = null;

  protected readonly isLoading = computed(() => this.store.status() !== 'ready' || this.run() === null);
  protected readonly phase = computed(() => {
    const run = this.run();
    if (run === null) {
      return null;
    }
    // A failed refresh freezes the graph as last read: nothing on it is live any more (G8).
    return this.store.failure() !== null && run.phase !== 'never' && run.phase !== 'ended'
      ? 'stale'
      : run.phase;
  });
  protected readonly view = computed((): TeamGraphView => {
    const graph = this.store.graph();
    const run = this.run();
    const phase = this.phase();
    if (graph === null || run === null || phase === null) {
      return SKELETON;
    }
    return teamGraphViewOf({ graph, config: this.config(), run: { ...run, phase } });
  });
  protected readonly isMoving = computed(() => {
    const phase = this.phase();
    return !this.isLoading() && phase !== null && isMovingPhase(phase);
  });
  protected readonly hasHero = computed(() => {
    const phase = this.phase();
    return (
      !this.isLoading() &&
      (phase === 'running' || phase === 'waiting' || phase === 'paused' || phase === 'stale')
    );
  });
  /** On the iPhone «Вы» gives way to the questions block above the graph. */
  protected readonly nodes = computed(() =>
    this.isPhone() ? this.view().nodes.filter((node) => node.id !== 'you') : this.view().nodes,
  );
  private readonly edges = computed((): readonly TeamGraphEdge[] =>
    this.isLoading()
      ? []
      : this.isPhone()
        ? this.view().edges.filter((edge) => edge.from !== 'you' && edge.to !== 'you')
        : this.view().edges,
  );
  protected readonly labels = computed((): ReadonlyMap<TeamGraphNodeId, string> => {
    this.lang();
    const t = (key: string, params?: Readonly<Record<string, unknown>>): string =>
      this.transloco.translate(key, params);
    return new Map(
      this.view().nodes.map((node) => [
        node.id,
        this.isLoading() ? t(nodeNameKeyOf(node.id)) : nodeLabelOf(t, node),
      ]),
    );
  });
  protected readonly rovingNode = computed((): TeamGraphNodeId => {
    const ids = this.nodes().map((node) => node.id);
    return ids.includes(this.focusedNode()) ? this.focusedNode() : (ids[0] ?? 'pm');
  });
  protected readonly selectedKey = computed(() => {
    const selection = this.selection();
    return selection === null ? null : selectionKeyOf(selection);
  });
  protected readonly selectedHelper = computed(() => {
    const selection = this.selection();
    return selection?.kind === 'helper' ? selection.role : null;
  });
  protected readonly isPanelOpen = computed(
    () => !this.isPhone() && this.selection() !== null && !this.isLoading(),
  );
  protected readonly openQuestions = computed(() => this.store.graph()?.owner.openQuestions ?? 0);
  protected readonly questionsLink = computed(() => projectQuestionsRouteOf(this.slug()));
  protected readonly ownStaleTime = computed(() =>
    this.store.status() === 'ready' && this.store.failure() !== null && !this.isRunStale()
      ? this.store.readAt()
      : null,
  );
  protected readonly nowMs = computed(() => this.store.readAt()?.getTime() ?? 0);

  private readonly detailsState = computed((): TeamGraphDetailsState | null => {
    const selection = this.selection();
    const graph = this.store.graph();
    if (selection === null || graph === null) {
      return null;
    }
    return {
      selection,
      view: this.view(),
      graph,
      config: this.config(),
      slug: this.slug(),
      canManage: this.canManage(),
    };
  });
  protected readonly panel = computed(() => (this.isPhone() ? null : this.detailsState()));

  constructor() {
    effect((onCleanup) => {
      const slug = this.slug();
      untracked(() => {
        this.selection.set(null);
        this.config.set(null);
        const stop = this.store.watch(slug);
        void this.loadConfig(slug);
        onCleanup(stop);
      });
    });
    let stampTimer: ReturnType<typeof setTimeout> | null = null;
    effect(() => {
      this.store.readAt();
      if (untracked(this.store.mergedSinceLastRead) === 0) {
        return;
      }
      this.isStamping.set(true);
      if (stampTimer !== null) {
        clearTimeout(stampTimer);
      }
      stampTimer = setTimeout(() => this.isStamping.set(false), STAMP_MS);
    });
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => this.layoutTick.update((n) => n + 1));
    observer?.observe(host);
    inject(DestroyRef).onDestroy(() => {
      observer?.disconnect();
      if (stampTimer !== null) {
        clearTimeout(stampTimer);
      }
      this.sheetRef?.close();
    });
    afterEveryRender({ read: () => this.measureEdges() });
  }

  protected onGraphKey(event: KeyboardEvent): void {
    const ids = this.nodes().map((node) => node.id);
    const at = ids.indexOf(this.rovingNode());
    const targets: Readonly<Record<string, number>> = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      Home: 0,
      End: ids.length - 1,
    };
    const target = targets[event.key];
    if (target === undefined || ids.length === 0) {
      return;
    }
    event.preventDefault();
    const id = ids[Math.max(0, Math.min(ids.length - 1, target))];
    if (id !== undefined) {
      this.focusedNode.set(id);
      this.focusSelectable(id);
    }
  }

  protected onNodeFocus(id: TeamGraphNodeId): void {
    this.focusedNode.set(id);
  }

  protected open(selection: TeamGraphSelection): void {
    const key = selectionKeyOf(selection);
    if (this.selectedKey() === key && !this.isPhone()) {
      this.close();
      return;
    }
    this.selection.set(selection);
    if (this.isPhone()) {
      this.openSheet(selection);
      return;
    }
    afterNextRender(
      () =>
        this.graphElement()
          ?.nativeElement.closest('.tg')
          ?.querySelector<HTMLElement>('.tg-details__title')
          ?.focus(),
      { injector: this.injector },
    );
  }

  protected close(): void {
    const selection = this.selection();
    this.selection.set(null);
    if (selection !== null) {
      afterNextRender(() => this.focusSelectable(selectionKeyOf(selection)), { injector: this.injector });
    }
  }

  protected onEscape(event: Event): void {
    if (this.selection() === null || this.isPhone()) {
      return;
    }
    // The page closes its pane on Escape; an open panel is closed first.
    event.preventDefault();
    this.close();
  }

  protected async retry(): Promise<void> {
    await Promise.all([
      this.store.refresh(),
      this.config() === null ? this.loadConfig(this.slug()) : undefined,
    ]);
  }

  private openSheet(selection: TeamGraphSelection): void {
    this.sheetRef?.close();
    const title =
      selection.kind === 'node'
        ? this.transloco.translate(nodeNameKeyOf(selection.id))
        : this.transloco.translate(roleNameKeyOf(selection.role));
    const data: TeamGraphDetailsSheetData = { state: this.detailsState };
    const ref = this.sheet.open(TeamGraphDetailsSheet, { title, data });
    this.sheetRef = ref;
    ref.closed.subscribe(() => {
      if (this.sheetRef === ref) {
        this.sheetRef = null;
        this.selection.set(null);
      }
    });
  }

  private async loadConfig(slug: string): Promise<void> {
    const read = await this.configClient.load(slug);
    // A late answer for another project is dropped.
    if (read.ok && slug === untracked(this.slug)) {
      this.config.set(read.view.resolved);
    }
  }

  private focusSelectable(key: string): void {
    this.graphElement()
      ?.nativeElement.closest('.tg')
      ?.querySelector<HTMLElement>(`[data-select="${key}"]`)
      ?.focus();
  }

  /** Reads the node boxes after a render and writes only when the geometry changed, so it settles in one pass. */
  private measureEdges(): void {
    this.layoutTick();
    const graph = this.graphElement()?.nativeElement;
    const edges = this.edges();
    if (graph === undefined || edges.length === 0) {
      if (this.edgePaths().length > 0) {
        this.edgePaths.set([]);
      }
      return;
    }
    const origin = graph.getBoundingClientRect();
    const boxOf = (id: TeamGraphNodeId): Box | null => {
      const rect = graph.querySelector(`[data-node="${id}"]`)?.getBoundingClientRect();
      return rect === undefined
        ? null
        : {
            left: rect.left - origin.left,
            top: rect.top - origin.top,
            width: rect.width,
            height: rect.height,
          };
    };
    const developers = boxOf('developers');
    const qa = boxOf('qa');
    // The layout says its own direction: the gates sit under the developers once the graph runs top to bottom.
    const isVertical = developers !== null && qa !== null && qa.top >= developers.top + developers.height - 1;
    const paths: EdgePath[] = [];
    for (const edge of edges) {
      const from = boxOf(edge.from);
      const to = boxOf(edge.to);
      if (from !== null && to !== null && from.width > 0 && to.width > 0) {
        paths.push(edgePathOf(edge, from, to, isVertical));
      }
    }
    if (JSON.stringify(paths) !== JSON.stringify(this.edgePaths())) {
      this.edgePaths.set(paths);
    }
  }

  protected isGate(id: TeamGraphNodeId): boolean {
    return GATES.includes(id);
  }
}
