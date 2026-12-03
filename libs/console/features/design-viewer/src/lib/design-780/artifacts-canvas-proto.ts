import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { DOCUMENT } from '@angular/common';
import { TranslocoService } from '@console/shared/i18n';
import { Icon } from '@console/shared/ui';
import { DEVICE_SIZE, LIVE_DOCS, type DesignDoc, type DesignFrame } from './live/design-doc';
import { LiveEditor, type EditorStart } from './live/live-editor';
import { LiveFrame } from './live/live-frame';
import { liveText, type LiveCopyKey } from './live/live.copy';
import { BOARD } from './canvas.board.generated';
import {
  boardLayoutOf,
  intersects,
  SLOT,
  type FeatureFilter,
  type FrameLayout,
  type Rect,
  type SlotLayout,
  type ThemeMode,
} from './canvas-layout';
import { COPY, format, type CopyKey } from './canvas.copy';
import type { BoardData, BoardFeature, BoardScreen, Lang, Stamp } from './canvas.model';

// Design prototype for #780 (UX spec on the issue, owner answers 2026-12-03: «всё как рекомендовано»). Over the
// real screens of docs/design (downsized copies), not wired to any API and never exported from the lib: the
// stories under «Design/780» are its only consumer. Frames are HTML in one transformed layer; only the frames in
// view render their images (level of detail by zoom), decision threads are one decorative SVG.

export type CanvasDevice = 'mac' | 'phone';
export type CanvasScenario = 'loaded' | 'loading' | 'empty' | 'error' | 'partial';
export type CanvasView = 'canvas' | 'list';
type Lod = 'map' | 'overview' | 'detail';

interface Camera {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

interface OpenScreen {
  readonly issue: number;
  readonly screen: BoardScreen;
}

const MIN_K = 0.04;
const MAX_K = 3;
const MAP_BELOW = 0.2;
const DETAIL_ABOVE = 0.55;
const MINIMAP_W = 232;
const MINIMAP_H = 140;
const PAN_STEP = 120;
const EMPTY_BOARD: BoardData = { features: [], decisions: [] };

@Component({
  selector: 'tc-artifacts-canvas-proto',
  imports: [Icon, LiveEditor, LiveFrame],
  templateUrl: './artifacts-canvas-proto.html',
  styleUrl: './artifacts-canvas-proto.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'cv',
    '[class.cv--phone]': 'device() === "phone"',
    '[class.cv--flying]': 'flying()',
    '[class.cv--panning]': 'panning()',
    '[attr.data-lod]': 'lod()',
    '[attr.lang]': 'lang()',
    '(keydown)': 'onKey($event)',
  },
})
export class ArtifactsCanvasProto {
  readonly device = input<CanvasDevice>('mac');
  readonly scenario = input<CanvasScenario>('loaded');
  readonly initialView = input<CanvasView>('canvas');
  /** The frame the camera settles on; `null` fits the «Ждут вас» row (or everything). */
  readonly focusIssue = input<number | null>(null);
  /** `map` opens zoomed out to the whole board; `screen` zooms into the first screen of the focus. */
  readonly initialZoom = input<'fit' | 'map' | 'screen'>('fit');
  readonly expandedIssue = input<number | null>(null);
  readonly initialTheme = input<ThemeMode | null>(null);
  readonly openOnStart = input<number | null>(null);
  /** Plays the entrance: the whole board as a map, then a flight to the focus. */
  readonly intro = input(false);
  readonly showJump = input(false);
  readonly selectOnStart = input<number | null>(null);
  /** Opens Правка of that feature's live frame on start (#780 «Живые блоки»). */
  readonly editIssue = input<number | null>(null);
  readonly editStart = input<EditorStart>('editing');
  readonly editSample = input(false);
  readonly editSelect = input<string | null>(null);

  private readonly transloco = inject(TranslocoService);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly viewport = viewChild<ElementRef<HTMLElement>>('viewport');
  private readonly jumpInput = viewChild<ElementRef<HTMLInputElement>>('jumpInput');

  private readonly activeLang = toSignal(this.transloco.langChanges$, {
    initialValue: this.transloco.getActiveLang(),
  });
  protected readonly lang = computed<Lang>(() => (this.activeLang() === 'en' ? 'en' : 'ru'));

  protected readonly view = linkedSignal(() => this.initialView());
  protected readonly themeMode = linkedSignal<ThemeMode>(() => this.initialTheme() ?? this.appTheme());
  protected readonly filter = signal<FeatureFilter>('all');
  protected readonly expanded = linkedSignal<ReadonlySet<number>>(() => {
    const issue = this.expandedIssue();
    return new Set(issue === null ? [] : [issue]);
  });
  protected readonly camera = signal<Camera>({ x: 0, y: 0, k: 0.3 });
  protected readonly size = signal({ w: 1200, h: 720 });
  protected readonly flying = signal(false);
  protected readonly panning = signal(false);
  protected readonly selectedSlot = signal<string | null>(null);
  protected readonly selectedIssue = signal<number | null>(null);
  protected readonly hoverRef = signal<string | null>(null);
  protected readonly jumpOpen = linkedSignal(() => this.showJump());
  protected readonly jumpQuery = signal('');
  protected readonly jumpIndex = signal(0);
  protected readonly minimapOn = signal(true);
  protected readonly opened = signal<OpenScreen | null>(null);
  protected readonly announcement = signal('');
  protected readonly retried = signal(false);
  protected readonly loaded = signal<ReadonlySet<string>>(new Set());

  protected readonly editing = linkedSignal(() => this.editIssue());
  protected readonly editDoc = computed<DesignDoc | null>(() => {
    const issue = this.editing();
    return issue === null ? null : (LIVE_DOCS[issue] ?? null);
  });

  /** The live round goes on top of a feature's rounds; its older screenshot rounds stay in the stack (spec Q9). */
  protected readonly board = computed<BoardData>(() => {
    if (this.scenario() === 'empty') {
      return EMPTY_BOARD;
    }
    const theme = this.appTheme();
    return {
      ...BOARD,
      features: BOARD.features.map((feature) => {
        const doc = LIVE_DOCS[feature.issue];
        if (doc === undefined) {
          return feature;
        }
        const screens: BoardScreen[] = doc.frames.map((frame) => ({
          file: `${frame.id}.design`,
          src: '',
          w: DEVICE_SIZE[frame.device].w,
          h: DEVICE_SIZE[frame.device].h,
          device: frame.device,
          theme,
          state: frame.state,
          stateLabel: { ru: frame.name, en: frame.name },
          caption: frame.name,
          variant: null,
          live: { issue: feature.issue, frameId: frame.id },
        }));
        const round = {
          id: `live-${doc.round}`,
          label: { ru: `Раунд ${doc.round} · живые блоки`, en: `Round ${doc.round} · live blocks` },
          picked: null,
          path: `docs/design/${feature.issue}/${doc.round}/design.json`,
          screens,
        };
        return { ...feature, rounds: [round, ...feature.rounds] };
      }),
    };
  });
  protected readonly layout = computed(() =>
    boardLayoutOf(this.board(), {
      themeMode: this.themeMode(),
      expanded: this.expanded(),
      filter: this.filter(),
      lang: this.lang(),
      shelfWidth: this.device() === 'phone' ? 5200 : 9600,
    }),
  );
  protected readonly isBoardReady = computed(
    () => this.scenario() === 'loaded' || this.scenario() === 'partial' || this.retried(),
  );

  protected readonly lod = computed<Lod>(() => {
    const k = this.camera().k;
    return k < MAP_BELOW ? 'map' : k < DETAIL_ABOVE ? 'overview' : 'detail';
  });

  /** The board rectangle in view, with half a screen of margin so a pan never shows an empty frame. */
  private readonly visibleRect = computed<Rect>(() => {
    const { x, y, k } = this.camera();
    const { w, h } = this.size();
    return { x: (-x - w / 2) / k, y: (-y - h / 2) / k, w: (w * 2) / k, h: (h * 2) / k };
  });

  protected readonly visibleFrames = computed(() => {
    const rect = this.visibleRect();
    return this.layout().frames.filter((frame) => intersects(frame, rect));
  });

  protected readonly visibleIssues = computed(
    () => new Set(this.visibleFrames().map((frame) => frame.feature.issue)),
  );

  protected readonly worldTransform = computed(() => {
    const { x, y, k } = this.camera();
    return `translate(${x}px, ${y}px) scale(${k})`;
  });

  protected readonly gridStyle = computed(() => {
    const { x, y, k } = this.camera();
    const step = 48 * k * (k < 0.25 ? 4 : 1);
    return { size: `${step}px ${step}px`, position: `${x}px ${y}px` };
  });

  protected readonly zoomPercent = computed(() => Math.round(this.camera().k * 100));

  protected readonly waiting = computed(() =>
    this.layout().frames.filter((frame) => frame.feature.stamp === 'awaiting'),
  );

  protected readonly shownCount = computed(
    () => this.layout().frames.filter((frame) => !frame.isDimmed).length,
  );

  protected readonly jumpResults = computed(() => {
    const query = this.jumpQuery().trim().toLowerCase().replace(/^#/, '');
    const frames = this.layout().frames;
    if (query === '') {
      return frames;
    }
    return frames.filter(
      (frame) =>
        String(frame.feature.issue).startsWith(query) ||
        frame.feature.title[this.lang()].toLowerCase().includes(query) ||
        frame.feature.title.en.toLowerCase().includes(query),
    );
  });

  protected readonly selectedFrame = computed(() => {
    const issue = this.selectedIssue();
    return issue === null
      ? null
      : (this.layout().frames.find((frame) => frame.feature.issue === issue) ?? null);
  });

  protected readonly selectedScreen = computed(() => {
    const key = this.selectedSlot();
    const frame = this.selectedFrame();
    if (key === null || frame === null) {
      return null;
    }
    for (const round of frame.rounds) {
      const slot = round.slots.find((item) => item.key === key);
      if (slot !== undefined) {
        return slot;
      }
    }
    return null;
  });

  protected readonly minimap = computed(() => {
    const bounds = this.layout().bounds;
    const scale = Math.min(MINIMAP_W / Math.max(bounds.w, 1), MINIMAP_H / Math.max(bounds.h, 1));
    const { x, y, k } = this.camera();
    const { w, h } = this.size();
    const view = { x: (-x / k) * scale, y: (-y / k) * scale, w: (w / k) * scale, h: (h / k) * scale };
    return {
      scale,
      w: bounds.w * scale,
      h: bounds.h * scale,
      frames: this.layout().frames.map((frame) => ({
        key: frame.feature.issue,
        x: frame.x * scale,
        y: frame.y * scale,
        w: Math.max(2, frame.w * scale),
        h: Math.max(2, frame.h * scale),
        stamp: frame.feature.stamp,
        isDimmed: frame.isDimmed,
      })),
      view,
    };
  });

  /** Every screen of the opened frame's shown rounds, in reading order, for ← / → in the viewer. */
  private readonly openedSequence = computed(() => {
    const opened = this.opened();
    if (opened === null) {
      return [];
    }
    const feature = this.board().features.find((item) => item.issue === opened.issue);
    return feature === undefined ? [] : feature.rounds.flatMap((round) => round.screens);
  });

  protected readonly openedIndex = computed(() => {
    const opened = this.opened();
    return opened === null ? -1 : this.openedSequence().indexOf(opened.screen);
  });

  protected readonly openedTotal = computed(() => this.openedSequence().length);

  private readonly pointers = new Map<number, { x: number; y: number }>();
  private dragStart: { x: number; y: number; cam: Camera; moved: boolean } | null = null;
  private pinchStart: { distance: number; cam: Camera; cx: number; cy: number } | null = null;
  private flightTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTap = 0;

  constructor() {
    afterNextRender(() => {
      const element = this.viewport()?.nativeElement;
      if (element === undefined) {
        return;
      }
      const observer = new ResizeObserver(([entry]) => {
        if (entry !== undefined) {
          this.size.set({ w: entry.contentRect.width, h: entry.contentRect.height });
        }
      });
      observer.observe(element);
      this.size.set({ w: element.clientWidth, h: element.clientHeight });
      const wheel = (event: WheelEvent): void => this.onWheel(event);
      element.addEventListener('wheel', wheel, { passive: false });
      this.destroyRef.onDestroy(() => {
        observer.disconnect();
        element.removeEventListener('wheel', wheel);
        if (this.flightTimer !== null) {
          clearTimeout(this.flightTimer);
        }
      });
      this.start();
    });
  }

  protected t(key: CopyKey, values: Readonly<Record<string, string | number>> = {}): string {
    return format(COPY[this.lang()][key], values);
  }

  protected title(feature: BoardFeature): string {
    return feature.title[this.lang()];
  }

  protected stampText(stamp: Stamp | null): string {
    switch (stamp) {
      case 'awaiting':
        return this.t('stampAwaiting');
      case 'approved':
        return this.t('stampApproved');
      case 'merged':
        return this.t('stampMerged');
      default:
        return '';
    }
  }

  protected frameA11y(frame: FrameLayout): string {
    return this.t('frameA11y', {
      n: frame.feature.issue,
      title: this.title(frame.feature),
      stamp: this.stampText(frame.feature.stamp),
      count: this.t('screensN', { n: frame.screenCount }),
    });
  }

  protected screenA11y(slot: SlotLayout): string {
    const screen = slot.front;
    if (screen === null) {
      return '';
    }
    return this.t('screenA11y', {
      caption: screen.stateLabel[this.lang()],
      device: screen.device === 'mac' ? this.t('deviceMac') : this.t('devicePhone'),
      theme: screen.theme === 'dark' ? this.t('themeDark') : this.t('themeLight'),
    });
  }

  protected themeWord(screen: BoardScreen): string {
    return screen.theme === 'dark' ? this.t('themeDark') : this.t('themeLight');
  }

  protected stateCount(frame: FrameLayout): number {
    return new Set(frame.feature.rounds[0]?.screens.map((screen) => screen.state) ?? []).size;
  }

  protected isLoaded(src: string): boolean {
    return this.loaded().has(src);
  }

  protected markLoaded(src: string): void {
    this.loaded.update((set) => new Set(set).add(src));
  }

  protected decisionDate(date: string): string {
    const [, month, day] = date.split('-');
    return this.lang() === 'ru' ? `${Number(day)}.${month}` : `${month}/${day}`;
  }

  protected roundLabel(frame: FrameLayout, index: number): string {
    const round = frame.rounds[index]?.round;
    if (round === undefined) {
      return '';
    }
    return round.label?.[this.lang()] ?? this.t('roundN', { n: frame.feature.rounds.length - index });
  }

  protected slotStyle(slot: SlotLayout): Record<string, string> {
    return { left: `${slot.x}px`, top: `${slot.y}px`, width: `${slot.w}px`, height: `${slot.h}px` };
  }

  protected rectStyle(rect: Rect): Record<string, string> {
    return { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` };
  }

  // ───────────── camera ─────────────

  private start(): void {
    if (!this.isBoardReady()) {
      this.camera.set({ x: this.size().w / 2, y: this.size().h / 2, k: 0.1 });
      return;
    }
    const target = this.focusRect();
    if (this.intro()) {
      this.camera.set(this.cameraFor(this.layout().bounds, 48));
      this.flightTimer = setTimeout(() => this.fly(target), 900);
    } else {
      this.camera.set(
        this.initialZoom() === 'map' ? this.cameraFor(this.layout().bounds, 48) : this.cameraFor(target),
      );
    }
    const select = this.selectOnStart();
    if (select !== null) {
      this.selectFrame(select);
      const frame = this.layout().frames.find((item) => item.feature.issue === select);
      const slot = frame?.rounds[0]?.slots.find((item) => item.front !== null && item.device === 'mac');
      this.selectedSlot.set(slot?.key ?? null);
    }
    const open = this.openOnStart();
    if (open !== null) {
      const feature = this.board().features.find((item) => item.issue === open);
      const screens = feature?.rounds[0]?.screens ?? [];
      const mode = this.themeMode();
      const onDevice = screens.filter((item) => item.device === this.device());
      const screen =
        onDevice.find((item) => mode === 'both' || item.theme === mode) ?? onDevice[0] ?? screens[0];
      if (feature !== undefined && screen !== undefined) {
        this.opened.set({ issue: open, screen });
      }
    }
    if (this.jumpOpen()) {
      queueMicrotask(() => this.jumpInput()?.nativeElement.focus());
    }
  }

  private focusRect(): Rect {
    const layout = this.layout();
    const issue = this.focusIssue();
    const frame = issue === null ? null : layout.frames.find((item) => item.feature.issue === issue);
    if (frame !== null && frame !== undefined) {
      const earlier = frame.isExpanded ? frame.rounds[1] : undefined;
      if (earlier !== undefined) {
        return this.roundFocus(frame, earlier);
      }
      if (this.initialZoom() === 'screen') {
        const slot = frame.rounds[0]?.slots.find((item) => item.front !== null);
        if (slot !== undefined) {
          return { x: slot.x - 40, y: frame.y - 90, w: slot.w * 3.2, h: slot.y - frame.y + slot.h + 150 };
        }
      }
      return this.device() === 'phone'
        ? { ...frame, w: Math.min(frame.w, 760), h: Math.min(frame.h, 1500) }
        : frame;
    }
    const waiting = layout.frames.filter((item) => item.feature.stamp === 'awaiting');
    if (waiting.length > 0 && this.device() === 'mac') {
      return this.union(waiting);
    }
    const first = layout.frames[0];
    if (this.device() === 'phone' && first !== undefined) {
      return { x: first.x, y: first.y, w: first.w * 0.42, h: first.h };
    }
    return layout.bounds;
  }

  /** Fanned-out rounds: the earlier round in full, with the end of the current one above it for comparison. */
  private roundFocus(frame: FrameLayout, round: Rect): Rect {
    return { x: frame.x, y: round.y - 420, w: Math.max(round.w, 1200), h: round.h + 460 };
  }

  private union(rects: readonly Rect[]): Rect {
    const x = Math.min(...rects.map((rect) => rect.x));
    const y = Math.min(...rects.map((rect) => rect.y));
    const right = Math.max(...rects.map((rect) => rect.x + rect.w));
    const bottom = Math.max(...rects.map((rect) => rect.y + rect.h));
    return { x, y, w: right - x, h: bottom - y };
  }

  private cameraFor(rect: Rect, pad = this.device() === 'phone' ? 12 : 56): Camera {
    const { w, h } = this.size();
    const k = this.clampK(Math.min((w - pad * 2) / Math.max(rect.w, 1), (h - pad * 2) / Math.max(rect.h, 1)));
    return { k, x: w / 2 - (rect.x + rect.w / 2) * k, y: h / 2 - (rect.y + rect.h / 2) * k };
  }

  private clampK(k: number): number {
    return Math.min(MAX_K, Math.max(MIN_K, k));
  }

  private fly(rect: Rect, pad?: number): void {
    this.flying.set(true);
    this.camera.set(this.cameraFor(rect, pad));
    if (this.flightTimer !== null) {
      clearTimeout(this.flightTimer);
    }
    this.flightTimer = setTimeout(() => this.flying.set(false), 700);
  }

  private zoomAt(factor: number, cx: number, cy: number, animate = false): void {
    const cam = this.camera();
    const k = this.clampK(cam.k * factor);
    const ratio = k / cam.k;
    if (animate) {
      this.flying.set(true);
      if (this.flightTimer !== null) {
        clearTimeout(this.flightTimer);
      }
      this.flightTimer = setTimeout(() => this.flying.set(false), 420);
    }
    this.camera.set({ k, x: cx - (cx - cam.x) * ratio, y: cy - (cy - cam.y) * ratio });
  }

  protected zoomBy(factor: number): void {
    const { w, h } = this.size();
    this.zoomAt(factor, w / 2, h / 2, true);
  }

  protected fitAll(): void {
    this.fly(this.layout().bounds, 48);
    this.announce(this.t('fitAll'));
  }

  protected fitSelection(): void {
    const frame = this.selectedFrame();
    if (frame !== null) {
      this.jumpTo(frame.feature.issue);
    } else {
      this.fitAll();
    }
  }

  protected jumpTo(issue: number): void {
    const frame = this.layout().frames.find((item) => item.feature.issue === issue);
    if (frame === undefined) {
      return;
    }
    this.selectFrame(issue);
    this.fly(
      this.device() === 'phone'
        ? { ...frame, w: Math.min(frame.w, 1400), h: Math.min(frame.h, frame.w * 1.4) }
        : frame,
    );
    this.jumpOpen.set(false);
    this.jumpQuery.set('');
    this.announce(this.t('jumped', { n: issue, count: frame.screenCount }));
  }

  protected showWaiting(): void {
    const waiting = this.waiting();
    if (waiting.length > 0) {
      this.fly(this.union(waiting));
      this.selectFrame(waiting[0]?.feature.issue ?? null);
    }
  }

  private announce(text: string): void {
    this.announcement.set('');
    queueMicrotask(() => this.announcement.set(text));
  }

  // ───────────── pointer, wheel, pinch ─────────────

  private onWheel(event: WheelEvent): void {
    event.preventDefault();
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (event.ctrlKey || event.metaKey) {
      this.zoomAt(Math.exp(-event.deltaY * 0.01), event.clientX - box.left, event.clientY - box.top);
      return;
    }
    const cam = this.camera();
    this.camera.set({ ...cam, x: cam.x - event.deltaX, y: cam.y - event.deltaY });
  }

  protected onPointerDown(event: PointerEvent): void {
    if (this.view() !== 'canvas' || !this.isBoardReady()) {
      return;
    }
    const target = event.target as HTMLElement;
    const onControl = target.closest('a, input, .cv__chrome, .cv__minimap, .cv__inspector') !== null;
    if (onControl) {
      return;
    }
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    if (this.pointers.size === 1) {
      this.dragStart = { x: event.clientX, y: event.clientY, cam: this.camera(), moved: false };
    } else if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      if (a !== undefined && b !== undefined) {
        const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
        this.pinchStart = {
          distance: Math.hypot(a.x - b.x, a.y - b.y),
          cam: this.camera(),
          cx: (a.x + b.x) / 2 - box.left,
          cy: (a.y + b.y) / 2 - box.top,
        };
        this.dragStart = null;
      }
    }
  }

  protected onPointerMove(event: PointerEvent): void {
    if (!this.pointers.has(event.pointerId)) {
      return;
    }
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pinchStart !== null && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      if (a === undefined || b === undefined) {
        return;
      }
      const start = this.pinchStart;
      const k = this.clampK(start.cam.k * (Math.hypot(a.x - b.x, a.y - b.y) / start.distance));
      const ratio = k / start.cam.k;
      this.camera.set({
        k,
        x: start.cx - (start.cx - start.cam.x) * ratio,
        y: start.cy - (start.cy - start.cam.y) * ratio,
      });
      return;
    }
    const drag = this.dragStart;
    if (drag === null) {
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) {
      return;
    }
    this.dragStart = { ...drag, moved: true };
    this.panning.set(true);
    this.camera.set({ ...drag.cam, x: drag.cam.x + dx, y: drag.cam.y + dy });
  }

  protected onPointerUp(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    if (this.pointers.size < 2) {
      this.pinchStart = null;
    }
    const wasDrag = this.dragStart?.moved === true;
    this.dragStart = null;
    this.panning.set(false);
    if (wasDrag) {
      event.preventDefault();
      this.suppressClick = true;
      setTimeout(() => (this.suppressClick = false));
    }
  }

  private suppressClick = false;

  // ───────────── selection and opening ─────────────

  protected selectFrame(issue: number | null): void {
    this.selectedIssue.set(issue);
    this.selectedSlot.set(null);
  }

  protected onFrameHead(frame: FrameLayout): void {
    if (this.suppressClick) {
      return;
    }
    this.selectFrame(frame.feature.issue);
  }

  protected onSlotClick(frame: FrameLayout, slot: SlotLayout): void {
    if (this.suppressClick || slot.front === null) {
      return;
    }
    if (this.device() === 'phone') {
      const now = Date.now();
      if (now - this.lastTap < 320) {
        this.fly({ x: slot.x - 16, y: slot.y - 16, w: slot.w + 32, h: slot.h + 32 }, 12);
        this.lastTap = 0;
        return;
      }
      this.lastTap = now;
      this.openSlot(frame.feature.issue, slot.front);
      return;
    }
    this.selectedIssue.set(frame.feature.issue);
    this.selectedSlot.set(slot.key);
  }

  protected isLive(issue: number): boolean {
    return LIVE_DOCS[issue] !== undefined;
  }

  protected liveWord(key: LiveCopyKey): string {
    return liveText(this.lang(), key);
  }

  protected liveFrameOf(screen: BoardScreen): DesignFrame | null {
    const live = screen.live;
    return live === undefined
      ? null
      : (LIVE_DOCS[live.issue]?.frames.find((frame) => frame.id === live.frameId) ?? null);
  }

  protected deviceWidth(screen: BoardScreen): number {
    return DEVICE_SIZE[screen.device].w;
  }

  protected openEditor(issue: number): void {
    if (this.isLive(issue)) {
      this.editing.set(issue);
    }
  }

  /** A live frame opens Правка; a screenshot opens the viewer. */
  protected openSlot(issue: number, screen: BoardScreen): void {
    if (screen.live !== undefined) {
      this.openEditor(issue);
    } else {
      this.openScreen(issue, screen);
    }
  }

  protected openScreen(issue: number, screen: BoardScreen): void {
    this.opened.set({ issue, screen });
  }

  protected step(delta: number): void {
    const sequence = this.openedSequence();
    const opened = this.opened();
    if (opened === null || sequence.length === 0) {
      return;
    }
    const next = sequence[(this.openedIndex() + delta + sequence.length) % sequence.length];
    if (next !== undefined) {
      this.opened.set({ issue: opened.issue, screen: next });
    }
  }

  protected closeViewer(): void {
    this.opened.set(null);
  }

  protected toggleRounds(issue: number): void {
    this.expanded.update((set) => {
      const next = new Set(set);
      if (next.has(issue)) {
        next.delete(issue);
      } else {
        next.add(issue);
      }
      return next;
    });
    this.flying.set(true);
    if (this.flightTimer !== null) {
      clearTimeout(this.flightTimer);
    }
    this.flightTimer = setTimeout(() => {
      const frame = this.layout().frames.find((item) => item.feature.issue === issue);
      const earlier = frame?.isExpanded === true ? frame.rounds[1] : undefined;
      if (frame !== undefined) {
        this.fly(earlier !== undefined ? this.roundFocus(frame, earlier) : frame);
      }
    }, 60);
  }

  // ───────────── minimap ─────────────

  protected onMinimap(event: PointerEvent): void {
    if (event.type === 'pointermove' && event.buttons === 0) {
      return;
    }
    const box = (event.currentTarget as SVGElement).getBoundingClientRect();
    const { scale } = this.minimap();
    const bx = (event.clientX - box.left) / scale;
    const by = (event.clientY - box.top) / scale;
    const { k } = this.camera();
    const { w, h } = this.size();
    this.camera.set({ k, x: w / 2 - bx * k, y: h / 2 - by * k });
  }

  // ───────────── keyboard ─────────────

  protected onKey(event: KeyboardEvent): void {
    if (this.opened() !== null) {
      if (event.key === 'Escape') {
        this.closeViewer();
      } else if (event.key === 'ArrowRight') {
        this.step(1);
      } else if (event.key === 'ArrowLeft') {
        this.step(-1);
      } else {
        return;
      }
      event.preventDefault();
      return;
    }
    const inField = (event.target as HTMLElement).tagName === 'INPUT';
    if (inField) {
      this.onJumpKey(event);
      return;
    }
    const cam = this.camera();
    switch (event.key) {
      case '+':
      case '=':
        this.zoomBy(1.4);
        break;
      case '-':
        this.zoomBy(1 / 1.4);
        break;
      case '0':
        this.zoomBy(1 / cam.k);
        break;
      case '1':
        this.fitAll();
        break;
      case '2':
        this.fitSelection();
        break;
      case 'j':
      case 'J':
        this.jumpOpen.set(true);
        queueMicrotask(() => this.jumpInput()?.nativeElement.focus());
        break;
      case 'm':
      case 'M':
        this.minimapOn.update((on) => !on);
        break;
      case 'ArrowLeft':
        this.camera.set({ ...cam, x: cam.x + PAN_STEP });
        break;
      case 'ArrowRight':
        this.camera.set({ ...cam, x: cam.x - PAN_STEP });
        break;
      case 'ArrowUp':
        this.camera.set({ ...cam, y: cam.y + PAN_STEP });
        break;
      case 'ArrowDown':
        this.camera.set({ ...cam, y: cam.y - PAN_STEP });
        break;
      case 'Escape':
        this.selectFrame(null);
        this.jumpOpen.set(false);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  private onJumpKey(event: KeyboardEvent): void {
    const results = this.jumpResults();
    if (event.key === 'ArrowDown') {
      this.jumpIndex.update((i) => Math.min(results.length - 1, i + 1));
    } else if (event.key === 'ArrowUp') {
      this.jumpIndex.update((i) => Math.max(0, i - 1));
    } else if (event.key === 'Enter') {
      const hit = results[this.jumpIndex()];
      if (hit !== undefined) {
        this.jumpTo(hit.feature.issue);
      }
    } else if (event.key === 'Escape') {
      this.jumpOpen.set(false);
    } else {
      return;
    }
    event.preventDefault();
  }

  protected onJumpInput(value: string): void {
    this.jumpQuery.set(value);
    this.jumpIndex.set(0);
  }

  protected toggleJump(): void {
    this.jumpOpen.update((open) => !open);
    if (this.jumpOpen()) {
      queueMicrotask(() => this.jumpInput()?.nativeElement.focus());
    }
  }

  protected retry(): void {
    this.retried.set(true);
    queueMicrotask(() => this.camera.set(this.cameraFor(this.focusRect())));
  }

  protected setTheme(mode: ThemeMode): void {
    this.themeMode.set(mode);
  }

  protected setFilter(filter: FeatureFilter): void {
    this.filter.set(filter);
  }

  protected setView(view: CanvasView): void {
    this.view.set(view);
    if (view === 'canvas') {
      queueMicrotask(() => this.camera.set(this.cameraFor(this.focusRect())));
    }
  }

  private appTheme(): 'light' | 'dark' {
    const root = this.document.documentElement;
    const attr = root.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') {
      return attr;
    }
    return this.document.defaultView?.matchMedia('(prefers-color-scheme: dark)').matches === true
      ? 'dark'
      : 'light';
  }

  protected readonly skeletons = Array.from({ length: 9 }, (_, i) => ({
    x: (i % 3) * 2100,
    y: Math.floor(i / 3) * 1250,
    w: 1700 + ((i * 337) % 300),
    h: 900 + ((i * 211) % 160),
  }));

  protected readonly macSlot = SLOT.mac;
  protected readonly isPickedVariant = (slot: SlotLayout): boolean => slot.isPicked;
}
