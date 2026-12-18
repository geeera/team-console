import { DOCUMENT, Location } from '@angular/common';
import {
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
import { ActivatedRoute, Router } from '@angular/router';
import {
  boardLayoutOf,
  DesignBoardStore,
  intersects,
  unionOf,
  type BoardFilter,
  type BoardRowDevice,
  type BoardShot,
  type BoardThemeMode,
  type FrameLayout,
  type LiveDocState,
  type Rect,
  type SlotLayout,
} from '@console/entities/design-board';
import { ProjectSetupLink } from '@console/entities/project';
import { DesignEditor } from '@console/features/design-edit';
import { DesignViewer } from '@console/features/design-viewer';
import { localTimeOf, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import {
  ActionBar,
  ActionBarItem,
  Button,
  Callout,
  Icon,
  IconButton,
  isPhoneSignal,
  Menu,
  StateBlock,
} from '@console/shared/ui';
import { type DesignBoardDecisionDto, type DesignStamp, type DesignTheme } from '@shared/contracts';
import { CanvasDetails } from './canvas-details';
import { CanvasFrame } from './canvas-frame';
import { CanvasSlot } from './canvas-slot';
import { ImageLoadQueue } from './image-load-queue';
import { canvasViewPickOf, viewButtonLabelOf, viewMenuOf } from './view-menu';
import {
  cameraClearOf,
  cameraOpeningOf,
  cameraReadableOf,
  cameraFor,
  cameraShowing,
  clampZoom,
  grown,
  liveWithin,
  lodOf,
  viewOf,
  zoomedAt,
  type Camera,
  type Lod,
  type Size,
} from './camera';

/** At most this many live renderer iframes at once (addendum §2); the rest draw their last snapshot. */
export const LIVE_FRAME_BUDGET = 12;
const SHELF_MAC = 9600;
const SHELF_PHONE = 4200;
const MINIMAP = { w: 200, h: 130 } as const;
/** The minimap hides on a viewport narrower than this (spec §3). */
const MINIMAP_MIN_W = 1024;
const PAN_STEP = 120;
/** The part of a frame the phone opens on: the header and the first columns, readable on a 390 px screen. */
const PHONE_FOCUS = { w: 900, h: 1300 } as const;
const ZOOM_STEP = 1.4;
/** Air around the whole board when it is fitted (the opening and «Вписать»), in screen pixels. */
const WHOLE_BOARD_PAD = 48;
/** Air between a fitted board and the minimap/zoom corner, in screen pixels. */
const CORNER_GAP = 12;
const FLIGHT_MS = 420;
const DRAG_SLOP = 4;
const FILTERS: readonly BoardFilter[] = ['all', 'waiting', 'inWork', 'merged'];
const THEMES: readonly BoardThemeMode[] = ['light', 'dark', 'both'];

/** One stop of the roving tab order: a frame's heading or one of its screens, in board order. */
interface TabStop {
  readonly key: string;
  readonly issue: number;
  readonly rect: Rect;
}

function frameKeyOf(issue: number): string {
  return `f:${issue}`;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((item) => b.has(item));
}

/** A deep link's `s`: the screen's file, or the live frame's id. */
function shotIdOf(shot: BoardShot): string {
  return shot.kind === 'screen' ? shot.screen.file : shot.frame.id;
}

/**
 * «Артефакты» as a zoomable board of every design (#780 S5, UX spec + «Живые блоки» addendum): one frame per feature
 * laid out by `boardLayoutOf`, on the «Пульт» canvas (`tc-night`) in both themes. The board is HTML in one layer moved
 * by `transform` only; frames out of view draw no screens, «Карта» draws no screen at all, and at most
 * `LIVE_FRAME_BUDGET` live frames render through the sandboxed design renderer, the rest as their last snapshot.
 *
 * Accessibility (addendum §7): frame headings and screens are one roving tab stop in board order, each named with the
 * feature, stamp, state, device and theme; Enter opens; the live region speaks only on jump and fit.
 */
@Component({
  selector: 'tc-design-canvas',
  imports: [
    ActionBar,
    ActionBarItem,
    Button,
    Callout,
    CanvasDetails,
    CanvasFrame,
    CanvasSlot,
    DesignEditor,
    Icon,
    IconButton,
    ProjectSetupLink,
    StateBlock,
    TranslocoPipe,
  ],
  templateUrl: './design-canvas.html',
  styleUrl: './design-canvas.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // One queue per board: its screens share the six image loads (spec §0 Q7).
  providers: [{ provide: ImageLoadQueue, useFactory: () => new ImageLoadQueue() }],
  host: {
    class: 'dc',
    '[class.dc--phone]': 'isPhone()',
    '[attr.data-lod]': 'lod()',
    '(keydown)': 'onKey($event)',
  },
})
export class DesignCanvas {
  readonly slug = input.required<string>();
  /** Whether the viewer may send design revisions (the project's owner); a member's Правка is read-only (#1173). */
  readonly canWrite = input(true);

  private readonly store = inject(DesignBoardStore);
  private readonly viewer = inject(DesignViewer);
  private readonly menus = inject(Menu);
  private readonly transloco = inject(TranslocoService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly viewport = viewChild<ElementRef<HTMLElement>>('viewport');
  private readonly jumpInput = viewChild<ElementRef<HTMLInputElement>>('jumpInput');
  private readonly corner = viewChild<ElementRef<HTMLElement>>('corner');

  protected readonly isPhone = isPhoneSignal();
  private readonly lang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });

  protected readonly filters = FILTERS;
  protected readonly themes = THEMES;
  protected readonly minimapSize = MINIMAP;
  protected readonly skeletons = [0, 1, 2, 3, 4, 5];

  // ───────────── the board ─────────────

  protected readonly state = computed(() => {
    const state = this.store.state();
    // Another project's board (or failure) never shows under this one while it loads.
    return state.kind !== 'idle' && state.slug === this.slug() ? state : ({ kind: 'loading' } as const);
  });
  protected readonly board = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.board : null;
  });
  protected readonly refreshing = computed(() => {
    const state = this.state();
    return state.kind === 'ready' && state.refreshing;
  });
  protected readonly stale = computed(() => {
    const state = this.state();
    return state.kind === 'ready' ? state.stale : null;
  });
  protected readonly failure = computed(() => {
    const state = this.state();
    return state.kind === 'failed' ? state.failure : null;
  });
  protected readonly loadedTime = computed(() => {
    const board = this.board();
    return board === null ? '' : localTimeOf(board.loadedAt, this.lang());
  });

  protected readonly themeMode = signal<BoardThemeMode>(this.appTheme());
  protected readonly filter = signal<BoardFilter>('all');
  protected readonly expanded = signal<ReadonlySet<number>>(new Set());
  protected readonly layout = computed(() => {
    const board = this.board();
    return board === null
      ? null
      : boardLayoutOf(board, {
          themeMode: this.themeMode(),
          expanded: this.expanded(),
          filter: this.filter(),
          shelfWidth: this.isPhone() ? SHELF_PHONE : SHELF_MAC,
        });
  });
  protected readonly frames = computed(() => this.layout()?.frames ?? []);
  protected readonly waiting = computed(() =>
    this.frames().filter((frame) => frame.feature.stamp === 'awaiting'),
  );
  protected readonly shownCount = computed(() => this.frames().filter((frame) => !frame.isDimmed).length);
  /** The phone's «Вид» menu is open (#1423 S8). */
  protected readonly viewOpen = signal(false);
  protected readonly viewLabel = computed(() => {
    this.lang();
    return viewButtonLabelOf(this.filter(), (key, params) => this.t(key, params));
  });

  // ───────────── the camera ─────────────

  protected readonly camera = signal<Camera>({ x: 0, y: 0, k: 0.12 });
  protected readonly size = signal<Size>({ w: 0, h: 0 });
  protected readonly flying = signal(false);
  protected readonly panning = signal(false);
  protected readonly lod = computed<Lod>(() => lodOf(this.camera().k));
  protected readonly zoomPercent = computed(() => Math.round(this.camera().k * 100));
  protected readonly worldTransform = computed(() => {
    const { x, y, k } = this.camera();
    return `translate3d(${x}px, ${y}px, 0) scale(${k})`;
  });
  /**
   * The grid is a layer one cell larger than the viewport on every side, moved by `transform` within one cell: a pan
   * only moves it on the compositor, and only a zoom (a new cell size) paints it again.
   */
  protected readonly gridStyle = computed(() => {
    const { x, y, k } = this.camera();
    const { w, h } = this.size();
    // The grid coarsens on a far zoom so it never turns into noise.
    const step = 48 * k * (k < 0.25 ? 4 : 1);
    const offset = (value: number): number => (((value % step) + step) % step) - step;
    return {
      size: `${step}px ${step}px`,
      w: w + 2 * step,
      h: h + 2 * step,
      transform: `translate3d(${offset(x)}px, ${offset(y)}px, 0)`,
    };
  });
  private readonly view = computed(() => viewOf(this.camera(), this.size()));
  /** The frames whose screens draw: in view, with half a screen to spare. */
  protected readonly visibleIssues = computed(
    () => {
      const rect = grown(this.view(), 0.5);
      return new Set(
        this.frames().flatMap((frame) => (intersects(frame, rect) ? [String(frame.feature.issue)] : [])),
      );
    },
    { equal: sameSet },
  );
  /** The live budget: the nearest live slots in view, never on «Карта». */
  protected readonly liveKeys = computed(
    () => {
      if (this.lod() === 'map') return new Set<string>();
      const visible = this.visibleIssues();
      const candidates = this.frames()
        .filter((frame) => visible.has(String(frame.feature.issue)))
        .flatMap((frame) => frame.rounds.flatMap((round) => round.slots))
        .filter((slot) => slot.front?.kind === 'live');
      return new Set(liveWithin(candidates, this.view(), LIVE_FRAME_BUDGET).map((slot) => slot.key));
    },
    { equal: sameSet },
  );

  // ───────────── selection, jump, minimap ─────────────

  protected readonly selectedIssue = signal<number | null>(null);
  protected readonly selectedSlot = signal<string | null>(null);
  protected readonly focusKey = signal<string | null>(null);
  protected readonly selectedFrame = computed(() => this.frameOf(this.selectedIssue()));
  protected readonly selectedShot = computed(() => {
    const key = this.selectedSlot();
    const frame = this.selectedFrame();
    return key === null || frame === null ? null : (this.slotOf(frame, key) ?? null);
  });
  protected readonly tabStops = computed<readonly TabStop[]>(() =>
    this.frames().flatMap((frame) => [
      { key: frameKeyOf(frame.feature.issue), issue: frame.feature.issue, rect: frame },
      ...frame.rounds.flatMap((round) =>
        round.slots.flatMap((slot) =>
          slot.front === null ? [] : [{ key: slot.key, issue: frame.feature.issue, rect: slot }],
        ),
      ),
    ]),
  );
  /** The one element of the board in the Tab order. */
  protected readonly rovingKey = computed(() => {
    const key = this.focusKey();
    const stops = this.tabStops();
    return key !== null && stops.some((stop) => stop.key === key) ? key : (stops[0]?.key ?? null);
  });

  protected readonly jumpOpen = signal(false);
  protected readonly jumpQuery = signal('');
  protected readonly jumpIndex = signal(0);
  protected readonly jumpResults = computed(() => {
    const query = this.jumpQuery().trim().toLowerCase().replace(/^#/, '');
    const frames = this.frames();
    return query === ''
      ? frames
      : frames.filter(
          (frame) =>
            String(frame.feature.issue).startsWith(query) ||
            frame.feature.title.toLowerCase().includes(query),
        );
  });

  protected readonly minimapOn = signal(true);
  protected readonly showMinimap = computed(
    () => !this.isPhone() && this.minimapOn() && this.size().w >= MINIMAP_MIN_W && this.frames().length > 0,
  );
  protected readonly minimap = computed(() => {
    const bounds = this.layout()?.bounds ?? { x: 0, y: 0, w: 1, h: 1 };
    const scale = Math.min(MINIMAP.w / Math.max(bounds.w, 1), MINIMAP.h / Math.max(bounds.h, 1));
    const view = this.view();
    return {
      scale,
      w: Math.max(1, bounds.w * scale),
      h: Math.max(1, bounds.h * scale),
      frames: this.frames().map((frame) => ({
        issue: frame.feature.issue,
        x: frame.x * scale,
        y: frame.y * scale,
        w: Math.max(2, frame.w * scale),
        h: Math.max(2, frame.h * scale),
        stamp: frame.feature.stamp,
        isDimmed: frame.isDimmed,
      })),
      view: { x: view.x * scale, y: view.y * scale, w: view.w * scale, h: view.h * scale },
    };
  });

  protected readonly announcement = signal('');

  private placed = false;
  /** The camera the opening set, while the owner has not moved the board since; `null` once placed by hand. */
  private openingCamera: Camera | null = null;
  private flightTimer: ReturnType<typeof setTimeout> | null = null;
  private frameRequest: number | null = null;
  private pendingCamera: Camera | null = null;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private drag: { x: number; y: number; camera: Camera; moved: boolean } | null = null;
  private pinch: { distance: number; camera: Camera; cx: number; cy: number } | null = null;
  private suppressClick = false;

  constructor() {
    effect(() => {
      const slug = this.slug();
      untracked(() => {
        this.placed = false;
        this.openingCamera = null;
        void this.store.load(slug);
      });
    });
    // The first board of a project sets the camera once: the deep link, else the whole board (the phone: its first frame).
    effect(() => {
      const layout = this.layout();
      const size = this.size();
      if (layout === null || size.w === 0 || this.placed) return;
      untracked(() => this.place());
    });
    // The opening fit follows the viewport's size until the owner moves the board (#1518): the first one can be taken
    // before the page around the canvas has settled.
    effect(() => {
      this.size();
      untracked(() => {
        const opening = this.openingCamera;
        if (opening === null || this.camera() !== opening) {
          this.openingCamera = null;
          return;
        }
        this.refitOpening();
      });
    });
    // The viewport is drawn anew after a failed read is retried: its size and wheel follow the element on screen.
    effect((onCleanup) => {
      const element = this.viewport()?.nativeElement;
      if (element !== undefined) onCleanup(this.observeViewport(element));
    });
    this.destroyRef.onDestroy(() => {
      if (this.flightTimer !== null) clearTimeout(this.flightTimer);
      if (this.frameRequest !== null) cancelAnimationFrame(this.frameRequest);
    });
  }

  // ───────────── words ─────────────

  protected t(key: string, params: Record<string, unknown> = {}): string {
    this.lang();
    return this.transloco.translate(`canvas.${key}`, params);
  }

  protected stampWord(stamp: DesignStamp | null): string {
    return stamp === null ? '' : this.t(`stamp.${stamp}`);
  }

  protected deviceWord(device: BoardRowDevice): string {
    return this.t(`device.${device}`);
  }

  protected frameName(frame: FrameLayout): string {
    const parts = [
      `#${frame.feature.issue} ${frame.feature.title}`,
      this.stampWord(frame.feature.stamp),
      this.t('a11y.screens', { count: frame.screenCount }),
    ];
    return parts.filter((part) => part !== '').join(', ');
  }

  /** «#781 Команда, Ждёт утверждения: Идёт прогон, Mac, светлая» (addendum §7). */
  protected slotName(frame: FrameLayout, slot: SlotLayout): string {
    const label = this.columnLabel(frame, slot);
    const theme = slot.front?.theme;
    const head = [`#${frame.feature.issue} ${frame.feature.title}`, this.stampWord(frame.feature.stamp)]
      .filter((part) => part !== '')
      .join(', ');
    const tail = [
      label,
      this.deviceWord(slot.device),
      theme === 'light' || theme === 'dark' ? this.t(`theme.${theme}One`) : '',
      slot.isPicked ? this.t('round.picked') : '',
    ].filter((part) => part !== '');
    return `${head}: ${tail.join(', ')}`;
  }

  private columnLabel(frame: FrameLayout, slot: SlotLayout): string {
    for (const round of frame.rounds) {
      const column = round.columns.find((item) => item.key === slot.column);
      if (column !== undefined) return column.label;
    }
    return slot.column;
  }

  // ───────────── shots ─────────────

  /** The live document to render, when it is the round this slot shows; else `null` (the snapshot stays). */
  protected liveDocument(frame: FrameLayout, slot: SlotLayout): unknown {
    if (!this.liveKeys().has(slot.key)) return null;
    const state: LiveDocState = this.store.liveDocOf(this.slug(), frame.feature.issue)();
    if (state.kind !== 'ready' || state.doc === null) return null;
    const round = frame.rounds.find((item) => item.slots.includes(slot))?.round;
    return round !== undefined && round.id === state.doc.round ? state.doc.document : null;
  }

  protected decisionsOf(frame: FrameLayout): DesignBoardDecisionDto[] {
    const refs = new Set(frame.feature.decisions);
    return this.board()?.decisions.filter((decision) => refs.has(decision.ref)) ?? [];
  }

  // ───────────── actions ─────────────

  protected checkAgain(): void {
    void this.store.checkAgain();
  }

  protected reload(): void {
    void this.store.load(this.slug());
  }

  protected toggleRounds(issue: number): void {
    this.expanded.update((set) => {
      const next = new Set(set);
      if (!next.delete(issue)) next.add(issue);
      return next;
    });
    const frame = this.frameOf(issue);
    if (frame !== null) this.fly(frame);
  }

  protected selectFrame(issue: number | null): void {
    if (this.suppressClick) return;
    this.selectedIssue.set(issue);
    this.selectedSlot.set(null);
    if (issue !== null) this.focusKey.set(frameKeyOf(issue));
    this.writeLink();
  }

  protected onSlotClick(frame: FrameLayout, slot: SlotLayout): void {
    if (this.suppressClick || slot.front === null) return;
    // On the phone a tap opens (spec §6); a single tap never zooms.
    if (this.isPhone()) {
      this.open(frame, slot);
      return;
    }
    this.selectedIssue.set(frame.feature.issue);
    this.selectedSlot.set(slot.key);
    this.focusKey.set(slot.key);
    this.writeLink();
  }

  /** The live frame in Правка (#1171), over the board; `null` while the board is shown. */
  protected readonly editing = signal<{
    readonly issue: number;
    readonly frameId: string;
    readonly theme: DesignTheme;
  } | null>(null);

  /**
   * A screenshot opens the #277 viewer at its file. A live frame whose document is drawn opens Правка (#1171) on its
   * double-click and Enter; until the document is there it opens the viewer at its snapshot.
   */
  protected open(frame: FrameLayout, slot: SlotLayout): void {
    const shot = slot.front;
    if (shot === null) return;
    if (shot.kind === 'live' && this.liveDocument(frame, slot) !== null) {
      this.editing.set({ issue: frame.feature.issue, frameId: shot.frame.id, theme: shot.theme });
      return;
    }
    const path = shot.kind === 'screen' ? shot.screen.path : shot.snapshot?.path;
    this.viewer.open({
      slug: this.slug(),
      issue: frame.feature.issue,
      title: frame.feature.title,
      ...(path === undefined ? {} : { screen: path }),
    });
  }

  protected openSelected(frame: FrameLayout): void {
    const slot = this.selectedShot();
    if (slot !== null) this.open(frame, slot);
  }

  protected openInteractive(frame: FrameLayout): void {
    this.viewer.open({
      slug: this.slug(),
      issue: frame.feature.issue,
      title: frame.feature.title,
      mode: 'interactive',
    });
  }

  protected jumpTo(issue: number): void {
    const frame = this.frameOf(issue);
    if (frame === null) return;
    this.selectedIssue.set(issue);
    this.selectedSlot.set(null);
    this.focusKey.set(frameKeyOf(issue));
    this.fly(this.focusRectOf(frame));
    this.closeJump();
    this.writeLink();
    this.announce(this.t('a11y.jumped', { n: issue, count: frame.screenCount }));
    this.focusStop(frameKeyOf(issue));
  }

  protected showWaiting(): void {
    const first = this.waiting()[0];
    const rect = unionOf(this.waiting());
    if (first === undefined || rect === null) return;
    this.selectedIssue.set(first.feature.issue);
    // The selection opens the details panel, which narrows the canvas: fit the view it leaves, not the one before it
    // (#1423 S9a: at 1280 the right column of cards was cut off and the zoom bar sat on a card).
    afterNextRender(
      () => {
        this.measureViewport();
        this.startFlight();
        this.setCamera(() =>
          cameraReadableOf(
            rect,
            first,
            this.size(),
            this.pad(),
            this.cornerSize(),
            this.layout()?.frames ?? [],
          ),
        );
      },
      { injector: this.injector },
    );
    this.announce(this.t('a11y.jumped', { n: first.feature.issue, count: first.screenCount }));
  }

  protected fitAll(): void {
    const bounds = this.layout()?.bounds;
    if (bounds === undefined) return;
    this.flyClear(bounds, WHOLE_BOARD_PAD);
    this.announce(this.t('a11y.fitAll'));
  }

  protected fitSelected(): void {
    const issue = this.selectedIssue();
    if (issue === null) {
      this.fitAll();
    } else {
      this.jumpTo(issue);
    }
  }

  protected zoomBy(factor: number): void {
    const { w, h } = this.size();
    this.startFlight();
    this.setCamera((camera) => zoomedAt(camera, factor, w / 2, h / 2));
  }

  /** The phone's «Вид»: the filter and the theme as one menu, one pick per opening (#1423 S8, UX audit F4). */
  protected async openView(event: Event): Promise<void> {
    const opener = event.currentTarget;
    if (this.viewOpen() || !(opener instanceof HTMLElement)) {
      return;
    }
    const spec = viewMenuOf(
      { filter: this.filter(), theme: this.themeMode() },
      this.filters,
      this.themes,
      (key, params) => this.t(key, params),
      { n: this.shownCount(), total: this.frames().length },
    );
    this.viewOpen.set(true);
    try {
      const picked = await this.menus.open(opener, spec, this.destroyRef);
      const pick = picked === null ? null : canvasViewPickOf(picked, this.filters, this.themes);
      if (pick?.kind === 'filter') {
        this.filter.set(pick.value);
      } else if (pick?.kind === 'theme') {
        this.themeMode.set(pick.value);
      }
    } finally {
      this.viewOpen.set(false);
    }
  }

  protected toggleJump(): void {
    if (this.jumpOpen()) {
      this.closeJump();
      return;
    }
    this.jumpOpen.set(true);
    this.jumpIndex.set(0);
    afterNextRender(() => this.jumpInput()?.nativeElement.focus(), { injector: this.injector });
  }

  protected closeJump(): void {
    this.jumpOpen.set(false);
    this.jumpQuery.set('');
  }

  protected onJumpInput(value: string): void {
    this.jumpQuery.set(value);
    this.jumpIndex.set(0);
  }

  protected onJumpKey(event: KeyboardEvent): void {
    const results = this.jumpResults();
    switch (event.key) {
      case 'ArrowDown':
        this.jumpIndex.update((i) => Math.min(results.length - 1, i + 1));
        break;
      case 'ArrowUp':
        this.jumpIndex.update((i) => Math.max(0, i - 1));
        break;
      case 'Enter': {
        const hit = results[this.jumpIndex()];
        if (hit !== undefined) this.jumpTo(hit.feature.issue);
        break;
      }
      case 'Escape':
        this.closeJump();
        this.viewport()?.nativeElement.focus();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  // ───────────── keyboard ─────────────

  protected onKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, tc-canvas-details, .dc__chrome') !== null) return;
    const stop = target.closest<HTMLElement>('[data-stop]')?.dataset['stop'] ?? null;
    if (stop !== null && this.onStopKey(event, stop)) {
      event.preventDefault();
      return;
    }
    if (target.closest('.dc__viewport') === null) return;
    switch (event.key) {
      case '+':
      case '=':
        this.zoomBy(ZOOM_STEP);
        break;
      case '-':
        this.zoomBy(1 / ZOOM_STEP);
        break;
      case '0':
        this.zoomBy(1 / this.latestCamera().k);
        break;
      case '1':
        this.fitAll();
        break;
      case '2':
        this.fitSelected();
        break;
      case 'j':
      case 'J':
        this.toggleJump();
        break;
      case 'm':
      case 'M':
        this.minimapOn.update((on) => !on);
        break;
      case 'ArrowLeft':
        this.setCamera((camera) => ({ ...camera, x: camera.x + PAN_STEP }));
        break;
      case 'ArrowRight':
        this.setCamera((camera) => ({ ...camera, x: camera.x - PAN_STEP }));
        break;
      case 'ArrowUp':
        this.setCamera((camera) => ({ ...camera, y: camera.y + PAN_STEP }));
        break;
      case 'ArrowDown':
        this.setCamera((camera) => ({ ...camera, y: camera.y - PAN_STEP }));
        break;
      case 'Escape':
        this.selectedIssue.set(null);
        this.selectedSlot.set(null);
        this.writeLink();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  /** The roving tree: arrows walk the board order, Home/End jump to its ends, Enter opens. */
  private onStopKey(event: KeyboardEvent, key: string): boolean {
    const stops = this.tabStops();
    const index = stops.findIndex((stop) => stop.key === key);
    if (index === -1) return false;
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = Math.min(stops.length - 1, index + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = Math.max(0, index - 1);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = stops.length - 1;
        break;
      case 'Enter': {
        const frame = this.frameOf(stops[index]?.issue ?? null);
        const slot = frame === null ? undefined : this.slotOf(frame, key);
        if (frame !== null && slot !== undefined) this.open(frame, slot);
        else if (frame !== null) this.jumpTo(frame.feature.issue);
        return true;
      }
      default:
        return false;
    }
    const target = stops[next];
    if (target !== undefined) {
      this.focusKey.set(target.key);
      this.setCamera((camera) => cameraShowing(camera, this.size(), target.rect, 24));
      this.focusStop(target.key);
    }
    return true;
  }

  /** Focus a stop once it is drawn: a screen of a frame that was out of view renders on the next pass. */
  private focusStop(key: string): void {
    afterNextRender(
      () => {
        const element = this.host.nativeElement.querySelector<HTMLElement>(
          `[data-stop="${CSS.escape(key)}"]`,
        );
        element?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  // ───────────── pointer, wheel, pinch ─────────────

  protected onPointerDown(event: PointerEvent): void {
    if (this.board() === null) return;
    const target = event.target as HTMLElement;
    if (target.closest('a, input, .dc__chrome') !== null) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    if (this.pointers.size === 1) {
      this.drag = { x: event.clientX, y: event.clientY, camera: this.latestCamera(), moved: false };
      return;
    }
    const [a, b] = [...this.pointers.values()];
    if (this.pointers.size === 2 && a !== undefined && b !== undefined) {
      const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
      this.pinch = {
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        camera: this.latestCamera(),
        cx: (a.x + b.x) / 2 - box.left,
        cy: (a.y + b.y) / 2 - box.top,
      };
      this.drag = null;
    }
  }

  protected onPointerMove(event: PointerEvent): void {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const [a, b] = [...this.pointers.values()];
    if (this.pinch !== null && a !== undefined && b !== undefined) {
      const { camera, distance, cx, cy } = this.pinch;
      this.moveCamera(zoomedAt(camera, Math.hypot(a.x - b.x, a.y - b.y) / distance, cx, cy));
      return;
    }
    const drag = this.drag;
    if (drag === null) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    this.drag = { ...drag, moved: true };
    this.panning.set(true);
    this.moveCamera({ ...drag.camera, x: drag.camera.x + dx, y: drag.camera.y + dy });
  }

  protected onPointerUp(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    const wasDrag = this.drag?.moved === true;
    this.drag = null;
    this.panning.set(false);
    if (wasDrag) {
      // The click that ends a drag must not select or open what the pointer happened to rest on.
      this.suppressClick = true;
      setTimeout(() => (this.suppressClick = false));
    }
  }

  private onWheel(event: WheelEvent): void {
    if (this.board() === null) return;
    event.preventDefault();
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const camera = this.latestCamera();
    if (event.ctrlKey || event.metaKey) {
      this.moveCamera(
        zoomedAt(camera, Math.exp(-event.deltaY * 0.01), event.clientX - box.left, event.clientY - box.top),
      );
      return;
    }
    this.moveCamera({ ...camera, x: camera.x - event.deltaX, y: camera.y - event.deltaY });
  }

  protected onMinimap(event: PointerEvent): void {
    if (event.type === 'pointermove' && event.buttons === 0) return;
    const box = (event.currentTarget as Element).getBoundingClientRect();
    const { scale } = this.minimap();
    const bx = (event.clientX - box.left) / scale;
    const by = (event.clientY - box.top) / scale;
    const { k } = this.latestCamera();
    const { w, h } = this.size();
    this.moveCamera({ k, x: w / 2 - bx * k, y: h / 2 - by * k });
  }

  /** Pointer and wheel moves land once per animation frame, so a fast trackpad never queues layouts. */
  private moveCamera(camera: Camera): void {
    this.pendingCamera = { ...camera, k: clampZoom(camera.k) };
    if (this.frameRequest !== null) return;
    this.frameRequest = requestAnimationFrame(() => {
      this.frameRequest = null;
      if (this.pendingCamera !== null) this.camera.set(this.pendingCamera);
      this.pendingCamera = null;
    });
  }

  /** The camera with any pointer or wheel move still waiting for its frame. */
  private latestCamera(): Camera {
    return this.pendingCamera ?? this.camera();
  }

  /**
   * A key's move lands at once, on top of a wheel or drag move still waiting for its frame: that move is taken in, not
   * dropped, and its frame no longer overwrites this one.
   */
  private setCamera(update: (camera: Camera) => Camera): void {
    const camera = update(this.latestCamera());
    this.pendingCamera = null;
    if (this.frameRequest !== null) {
      cancelAnimationFrame(this.frameRequest);
      this.frameRequest = null;
    }
    this.camera.set(camera);
  }

  // ───────────── camera moves ─────────────

  private place(): void {
    this.placed = true;
    const layout = this.layout();
    if (layout === null) return;
    const params = this.route.snapshot.queryParamMap;
    const linked = this.frameOf(Number(params.get('f') ?? NaN));
    if (linked !== null) {
      this.selectedIssue.set(linked.feature.issue);
      const shotId = params.get('s');
      const slot = linked.rounds
        .flatMap((round) => round.slots)
        .find((item) => item.front !== null && shotIdOf(item.front) === shotId);
      if (slot !== undefined) {
        this.selectedSlot.set(slot.key);
        this.focusKey.set(slot.key);
        this.camera.set(
          cameraFor({ x: slot.x - 40, y: slot.y - 40, w: slot.w + 80, h: slot.h + 80 }, this.size(), 24),
        );
        return;
      }
      this.focusKey.set(frameKeyOf(linked.feature.issue));
      this.camera.set(cameraFor(this.focusRectOf(linked), this.size(), this.pad()));
      return;
    }
    const first = layout.frames[0];
    if (this.isPhone() && first !== undefined) {
      this.camera.set(cameraFor(this.focusRectOf(first), this.size(), this.pad()));
    } else {
      // #1518 (UX audit P3-6): the whole board, so no frame opens cut at the edge, while its titles read; a board
      // too large for that opens on the «Ждут вас» frames at a readable zoom instead of a «Карта» of tiny names (#1523).
      const opening = this.openingCameraOf();
      if (opening === null) return;
      this.camera.set(opening);
      this.openingCamera = opening;
      // The corner (minimap, zoom bar) draws with this first camera; once it has a size, the opening view keeps every
      // frame out from under it, unless the owner has already moved the board.
      afterNextRender(
        () => {
          if (this.camera() !== opening) return;
          // Eased like every other whole view, so the board settles into place rather than jumping (#1423 S9a).
          this.startFlight();
          this.refitOpening();
        },
        { injector: this.injector },
      );
    }
  }

  /**
   * The opening's whole-board view again, for the viewport's size now: the page around the canvas can still settle
   * after the first fit (the header's actions, a banner), and the fit must follow it until the owner moves the board.
   */
  private refitOpening(): void {
    const camera = this.openingCameraOf();
    if (camera === null) return;
    this.camera.set(camera);
    this.openingCamera = camera;
  }

  /**
   * The whole board, clear of the minimap and zoom corner, when its titles read there; otherwise the waiting frames (or
   * the first frame) as «Показать» shows them (#1523), never selecting one, so the details panel stays closed.
   */
  private openingCameraOf(): Camera | null {
    const layout = this.layout();
    if (layout === null) return null;
    const first = layout.frames[0];
    if (first === undefined) return this.clearCameraOf(layout.bounds, WHOLE_BOARD_PAD);
    const focus = this.waiting()[0] ?? first;
    return cameraOpeningOf(
      layout.bounds,
      WHOLE_BOARD_PAD,
      unionOf(this.waiting()) ?? first,
      focus,
      this.size(),
      this.pad(),
      this.cornerSize(),
      layout.frames,
    );
  }

  /** On the phone a frame opens at its start, at a zoom where its screens draw (spec §6); elsewhere whole. */
  private focusRectOf(frame: FrameLayout): Rect {
    return this.isPhone()
      ? { x: frame.x, y: frame.y, w: Math.min(frame.w, PHONE_FOCUS.w), h: Math.min(frame.h, PHONE_FOCUS.h) }
      : frame;
  }

  private fly(rect: Rect, pad = this.pad()): void {
    this.startFlight();
    this.setCamera(() => cameraFor(rect, this.size(), pad));
  }

  private flyClear(rect: Rect, pad = this.pad()): void {
    this.startFlight();
    this.setCamera(() => this.clearCameraOf(rect, pad));
  }

  /** A whole view (fit, the waiting screens) keeps every frame out from under the minimap and zoom corner (#1423 S8 D4). */
  private clearCameraOf(rect: Rect, pad: number): Camera {
    return cameraClearOf(rect, this.size(), pad, this.cornerSize(), this.layout()?.frames ?? []);
  }

  /** The corner's size from the viewport's right and bottom edges, with air; none on the phone or before layout. */
  private cornerSize(): Size {
    const corner = this.corner()?.nativeElement;
    const viewport = this.viewport()?.nativeElement;
    if (corner === undefined || viewport === undefined) return { w: 0, h: 0 };
    const box = corner.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return { w: 0, h: 0 };
    const frame = viewport.getBoundingClientRect();
    return { w: frame.right - box.left + CORNER_GAP, h: frame.bottom - box.top + CORNER_GAP };
  }

  /** The camera eases to its target (`--dur-slow`, a frame under reduced motion); a drag cancels nothing. */
  private startFlight(): void {
    this.flying.set(true);
    if (this.flightTimer !== null) clearTimeout(this.flightTimer);
    this.flightTimer = setTimeout(() => this.flying.set(false), FLIGHT_MS);
  }

  private pad(): number {
    return this.isPhone() ? 12 : 56;
  }

  private announce(text: string): void {
    // Cleared first, so the same words twice are spoken twice.
    this.announcement.set('');
    setTimeout(() => this.announcement.set(text));
  }

  /** `?f=&s=` by `replaceState`: a selection is shareable, and panning never fills the history. */
  private writeLink(): void {
    const issue = this.selectedIssue();
    const shot = this.selectedShot()?.front ?? null;
    const tree = this.router.createUrlTree([], {
      relativeTo: this.route,
      queryParams: { f: issue, s: shot === null ? null : shotIdOf(shot) },
      queryParamsHandling: 'merge',
    });
    this.location.replaceState(this.router.serializeUrl(tree));
  }

  private frameOf(issue: number | null): FrameLayout | null {
    return issue === null ? null : (this.frames().find((frame) => frame.feature.issue === issue) ?? null);
  }

  private slotOf(frame: FrameLayout, key: string): SlotLayout | undefined {
    for (const round of frame.rounds) {
      const slot = round.slots.find((item) => item.key === key);
      if (slot !== undefined) return slot;
    }
    return undefined;
  }

  /** The viewport's size now, ahead of its observer: a fit right after a layout change needs the new one. */
  private measureViewport(): void {
    const element = this.viewport()?.nativeElement;
    if (element !== undefined) this.size.set({ w: element.clientWidth, h: element.clientHeight });
  }

  /** Measures the viewport and takes its wheel (not passive: the page must not scroll under the board). */
  private observeViewport(element: HTMLElement): () => void {
    const measure = (): void => this.size.set({ w: element.clientWidth, h: element.clientHeight });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    observer?.observe(element);
    untracked(measure);
    const wheel = (event: WheelEvent): void => this.onWheel(event);
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      observer?.disconnect();
      element.removeEventListener('wheel', wheel);
    };
  }

  private appTheme(): 'light' | 'dark' {
    const attr = this.document.documentElement.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') return attr;
    return this.document.defaultView?.matchMedia?.('(prefers-color-scheme: dark)').matches === true
      ? 'dark'
      : 'light';
  }
}
