import type {
  DesignBoardDecisionDto,
  DesignBoardDto,
  DesignBoardFeatureDto,
  DesignBoardFrameDto,
  DesignBoardRoundDto,
  DesignBoardScreenDto,
  DesignStamp,
  DesignTheme,
} from '@shared/contracts';

/** The board's theme toggle (UX spec §2.2): one theme on top, or both as a stacked pair. */
export type BoardThemeMode = DesignTheme | 'both';
/** The filters only dim frames, never remove them, so the map never jumps (spec §2.3). */
export type BoardFilter = 'all' | 'waiting' | 'inWork' | 'merged';
/** Device rows: Mac, iPhone, and «Экраны» for a screen of no known device or a custom-sized live frame. */
export type BoardRowDevice = 'mac' | 'phone' | 'other';

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** What a slot draws: a screenshot, or a live frame of a `tc-design/v1` document with its last snapshot. */
export type BoardShot =
  | { readonly kind: 'screen'; readonly screen: DesignBoardScreenDto; readonly theme: DesignTheme | null }
  | {
      readonly kind: 'live';
      readonly frame: DesignBoardFrameDto;
      readonly theme: DesignTheme;
      /** The round's screenshot of the same state, device and theme: drawn until (or instead of) the live frame. */
      readonly snapshot: DesignBoardScreenDto | null;
    };

export interface SlotLayout extends Rect {
  /** Stable across reads: `issue:round:column:device`. */
  readonly key: string;
  readonly device: BoardRowDevice;
  readonly column: string;
  /** The shot on top by the theme mode; `null` leaves a dotted «нет экрана» slot. */
  readonly front: BoardShot | null;
  /** The other theme, offset behind the front one in «Оба». */
  readonly back: BoardShot | null;
  /** The front shot is the other theme because the chosen one does not exist. */
  readonly isFallback: boolean;
  readonly isPicked: boolean;
}

export interface ColumnLayout extends Rect {
  readonly key: string;
  /** The state as the design names it: a live frame's name, else the screens' state. */
  readonly label: string;
  readonly variant: string | null;
  readonly isPicked: boolean;
}

export interface RowLabelLayout extends Rect {
  readonly device: BoardRowDevice;
}

export interface RoundLayout extends Rect {
  readonly round: DesignBoardRoundDto;
  /** 0 is the round on top (the newest); higher is older. */
  readonly index: number;
  /** The round's number for «Раунд N»: its place among the feature's rounds, oldest = 1. */
  readonly number: number;
  readonly isLive: boolean;
  readonly columns: readonly ColumnLayout[];
  readonly rows: readonly RowLabelLayout[];
  readonly slots: readonly SlotLayout[];
}

export interface DecisionCardLayout extends Rect {
  readonly decision: DesignBoardDecisionDto;
  /** The frame the card is pinned to; `null` in the «Решения» column. */
  readonly issue: number | null;
}

export interface ThreadLayout {
  readonly key: string;
  readonly ref: string;
  readonly issue: number;
  /** An SVG path in board pixels, from the frame's edge to the card. */
  readonly d: string;
}

export interface FrameLayout extends Rect {
  readonly feature: DesignBoardFeatureDto;
  /** Board order: frame order in the DOM, the Tab order and the jump list. */
  readonly order: number;
  readonly rounds: readonly RoundLayout[];
  readonly isExpanded: boolean;
  /** Earlier rounds folded in the paper stack behind the frame. */
  readonly hiddenRounds: number;
  readonly screenCount: number;
  readonly isLive: boolean;
  readonly isDimmed: boolean;
}

export interface BoardLayout {
  readonly frames: readonly FrameLayout[];
  readonly decisions: readonly DecisionCardLayout[];
  readonly threads: readonly ThreadLayout[];
  readonly decisionsColumn: Rect | null;
  readonly bounds: Rect;
}

export interface BoardLayoutOptions {
  readonly themeMode: BoardThemeMode;
  /** Features whose rounds are fanned out side by side. */
  readonly expanded: ReadonlySet<number>;
  readonly filter: BoardFilter;
  /** The widest a shelf of frames may grow before the next one starts (narrower on the phone). */
  readonly shelfWidth: number;
}

/** Board pixels at 100 %: a Mac screen at 1440 × 900 and an iPhone at 375 × 812, scaled to the same height band. */
export const BOARD_SLOT: Readonly<Record<BoardRowDevice, { readonly w: number; readonly h: number }>> = {
  mac: { w: 320, h: 200 },
  phone: { w: 112, h: 243 },
  other: { w: 320, h: 200 },
};
export const BOARD_FRAME_HEADER_H = 184;
/** A frame never grows sideways forever: its states wrap into another band past this many (spec §2.2). */
export const BOARD_MAX_COLUMNS = 12;

const COL_GAP = 28;
const NARROW_COL = 132;
const ROW_LABEL_W = 88;
const PAD = 32;
const STATE_HEAD_H = 34;
const CAPTION_H = 26;
const ROW_GAP = 30;
const BAND_GAP = 40;
const ROUND_GAP = 56;
const MIN_FRAME_W = 1240;
const DECISION_W = 248;
const DECISION_H = 112;
const DECISION_GAP = 18;
const FRAME_GAP_X = 160;
const FRAME_GAP_Y = 200;
const EMPTY_FRAME = { w: 960, h: 420 };
/**
 * A frame reserves its room on the shelf in these steps, so a screen added to it (a new state column, a new device
 * row) grows it inside the room it already holds and moves no other frame, until it crosses a step.
 */
const RESERVE_W = 2 * (BOARD_SLOT.mac.w + COL_GAP);
const RESERVE_H = 240;

const DEVICES: readonly BoardRowDevice[] = ['mac', 'phone', 'other'];
const STAMP_RANK: Readonly<Record<DesignStamp, number>> = { awaiting: 0, approved: 2, merged: 3 };
const UNSTAMPED_RANK = 1;

function isShown(feature: DesignBoardFeatureDto, filter: BoardFilter): boolean {
  switch (filter) {
    case 'waiting':
      return feature.stamp === 'awaiting';
    case 'merged':
      return feature.stamp === 'merged';
    case 'inWork':
      return feature.stamp !== 'merged';
    case 'all':
      return true;
  }
}

/** «Ждут утверждения» first, then open, approved and merged; the newest issue first inside each (spec §2.3). */
export function boardOrderOf(features: readonly DesignBoardFeatureDto[]): DesignBoardFeatureDto[] {
  const rank = (feature: DesignBoardFeatureDto): number =>
    feature.stamp === null ? UNSTAMPED_RANK : STAMP_RANK[feature.stamp];
  return [...features].sort((a, b) => rank(a) - rank(b) || b.issue - a.issue);
}

/** A round worth a place on the board: it has screens, or live frames to draw. */
function hasContent(round: DesignBoardRoundDto): boolean {
  return round.screens.length > 0 || (round.frames?.length ?? 0) > 0;
}

/** Newest first: the first is the one shown, the rest wait in the stack. */
export function shownRoundsOf(feature: DesignBoardFeatureDto): DesignBoardRoundDto[] {
  return feature.rounds.filter(hasContent).reverse();
}

function screenRowOf(screen: DesignBoardScreenDto): BoardRowDevice {
  return screen.device ?? 'other';
}

function frameRowOf(frame: DesignBoardFrameDto): BoardRowDevice {
  return typeof frame.device === 'string' ? frame.device : 'other';
}

/** One entry of a slot before the theme pick: a theme and what draws it. */
interface ThemedShot {
  readonly theme: DesignTheme | null;
  readonly shot: BoardShot;
}

interface Column {
  readonly key: string;
  readonly label: string;
  readonly variant: string | null;
  readonly cells: Map<BoardRowDevice, ThemedShot[]>;
}

function columnKeyOf(state: string, variant: string | null): string {
  return variant === null ? state : `${state}~${variant}`;
}

/** A state name as words: `no-sprint` → `no sprint`. */
function stateWordsOf(state: string): string {
  return state.replace(/[-_]+/g, ' ').trim();
}

function columnsOf(round: DesignBoardRoundDto): Column[] {
  const columns = new Map<string, Column>();
  const columnFor = (state: string, variant: string | null, label: string): Column => {
    const key = columnKeyOf(state, variant);
    const existing = columns.get(key);
    if (existing !== undefined) return existing;
    const created: Column = { key, label, variant, cells: new Map() };
    columns.set(key, created);
    return created;
  };
  const push = (column: Column, device: BoardRowDevice, entry: ThemedShot): void => {
    const cell = column.cells.get(device) ?? [];
    cell.push(entry);
    column.cells.set(device, cell);
  };
  const frames = round.frames;
  if (frames !== null) {
    // A live round: its frames, each with the round's screenshot of the same state as the snapshot.
    for (const device of DEVICES) {
      for (const frame of frames) {
        if (frameRowOf(frame) !== device) continue;
        const column = columnFor(frame.state, frame.variant, frame.name);
        for (const theme of frame.themes) {
          const snapshot =
            round.screens.find(
              (screen) =>
                screen.state === frame.state &&
                screenRowOf(screen) === device &&
                (screen.theme === theme || screen.theme === null) &&
                !screen.tooLarge,
            ) ?? null;
          push(column, device, { theme, shot: { kind: 'live', frame, theme, snapshot } });
        }
      }
    }
    return [...columns.values()];
  }
  for (const device of DEVICES) {
    for (const screen of round.screens) {
      if (screenRowOf(screen) !== device) continue;
      const column = columnFor(screen.state, screen.variant, stateWordsOf(screen.state) || screen.caption);
      push(column, device, { theme: screen.theme, shot: { kind: 'screen', screen, theme: screen.theme } });
    }
  }
  return [...columns.values()];
}

function pickShots(
  cell: readonly ThemedShot[],
  mode: BoardThemeMode,
): Pick<SlotLayout, 'front' | 'back' | 'isFallback'> {
  const first = cell[0]?.shot ?? null;
  const light = cell.find((entry) => entry.theme === 'light')?.shot ?? null;
  const dark = cell.find((entry) => entry.theme === 'dark')?.shot ?? null;
  if (light === null && dark === null) {
    // No theme is known: the first screen stands for every mode.
    return { front: first, back: null, isFallback: false };
  }
  if (mode === 'both') {
    return { front: light ?? dark, back: light !== null ? dark : null, isFallback: false };
  }
  const wanted = mode === 'light' ? light : dark;
  const other = mode === 'light' ? dark : light;
  return { front: wanted ?? other, back: null, isFallback: wanted === null };
}

function roundLayoutOf(
  feature: DesignBoardFeatureDto,
  round: DesignBoardRoundDto,
  index: number,
  top: number,
  mode: BoardThemeMode,
): RoundLayout {
  const columns = columnsOf(round);
  const devices = DEVICES.filter((device) => columns.some((column) => column.cells.has(device)));
  const colW = devices.some((device) => device !== 'phone') ? BOARD_SLOT.mac.w : NARROW_COL;
  const perBand = Math.min(columns.length, BOARD_MAX_COLUMNS);
  const bands = Math.max(1, Math.ceil(columns.length / BOARD_MAX_COLUMNS));
  const rowH = (device: BoardRowDevice): number => BOARD_SLOT[device].h + CAPTION_H;
  const bandH = STATE_HEAD_H + devices.reduce((sum, device) => sum + rowH(device) + ROW_GAP, 0);
  const left = PAD + ROW_LABEL_W;
  const roundKey = round.id ?? 'v0';
  const columnLayouts: ColumnLayout[] = [];
  const slots: SlotLayout[] = [];
  const rows: RowLabelLayout[] = [];
  columns.forEach((column, i) => {
    const x = left + (i % BOARD_MAX_COLUMNS) * (colW + COL_GAP);
    const bandTop = top + Math.floor(i / BOARD_MAX_COLUMNS) * (bandH + BAND_GAP);
    const isPicked = round.picked !== null && column.variant === round.picked;
    columnLayouts.push({
      x,
      y: bandTop,
      w: colW,
      h: STATE_HEAD_H,
      key: column.key,
      label: column.label,
      variant: column.variant,
      isPicked,
    });
    let y = bandTop + STATE_HEAD_H;
    for (const device of devices) {
      const size = BOARD_SLOT[device];
      const cell = column.cells.get(device) ?? [];
      slots.push({
        key: `${feature.issue}:${roundKey}:${column.key}:${device}`,
        x: x + (colW - size.w) / 2,
        y,
        w: size.w,
        h: size.h,
        device,
        column: column.key,
        isPicked,
        ...(cell.length === 0 ? { front: null, back: null, isFallback: false } : pickShots(cell, mode)),
      });
      y += rowH(device) + ROW_GAP;
    }
  });
  for (let band = 0; band < bands; band += 1) {
    let y = top + band * (bandH + BAND_GAP) + STATE_HEAD_H;
    for (const device of devices) {
      rows.push({ x: PAD, y, w: ROW_LABEL_W - 12, h: BOARD_SLOT[device].h, device });
      y += rowH(device) + ROW_GAP;
    }
  }
  const w = left + perBand * colW + Math.max(0, perBand - 1) * COL_GAP + PAD;
  const h = bands * bandH + (bands - 1) * BAND_GAP;
  const number = feature.rounds.filter(hasContent).indexOf(round) + 1;
  return {
    x: 0,
    y: top,
    w,
    h,
    round,
    index,
    number,
    isLive: round.frames !== null,
    columns: columnLayouts,
    rows,
    slots,
  };
}

interface FrameDraft {
  readonly rounds: readonly RoundLayout[];
  readonly w: number;
  readonly h: number;
  readonly isExpanded: boolean;
  readonly hiddenRounds: number;
}

function frameDraftOf(
  feature: DesignBoardFeatureDto,
  options: BoardLayoutOptions,
  pinned: number,
): FrameDraft {
  const all = shownRoundsOf(feature);
  const isExpanded = options.expanded.has(feature.issue) && all.length > 1;
  const shown = isExpanded ? all : all.slice(0, 1);
  const rounds: RoundLayout[] = [];
  let top = BOARD_FRAME_HEADER_H;
  shown.forEach((round, index) => {
    const layout = roundLayoutOf(feature, round, index, top, options.themeMode);
    rounds.push(layout);
    top += layout.h + ROUND_GAP;
  });
  const decisionsW = pinned > 0 ? DECISION_W + PAD : 0;
  const hiddenRounds = isExpanded ? 0 : Math.max(0, all.length - 1);
  if (rounds.length === 0) {
    const h = Math.max(EMPTY_FRAME.h, BOARD_FRAME_HEADER_H + pinned * (DECISION_H + DECISION_GAP) + PAD);
    return { rounds, w: EMPTY_FRAME.w + decisionsW, h, isExpanded, hiddenRounds };
  }
  const contentW = Math.max(MIN_FRAME_W, ...rounds.map((round) => round.w));
  const h = Math.max(
    top - ROUND_GAP + PAD,
    BOARD_FRAME_HEADER_H + pinned * (DECISION_H + DECISION_GAP) + PAD,
  );
  return { rounds, w: contentW + decisionsW, h, isExpanded, hiddenRounds };
}

function moveRect<T extends Rect>(rect: T, dx: number, dy: number): T {
  return { ...rect, x: rect.x + dx, y: rect.y + dy };
}

function moveRound(round: RoundLayout, dx: number, dy: number): RoundLayout {
  return {
    ...moveRect(round, dx, dy),
    columns: round.columns.map((column) => moveRect(column, dx, dy)),
    rows: round.rows.map((row) => moveRect(row, dx, dy)),
    slots: round.slots.map((slot) => moveRect(slot, dx, dy)),
  };
}

function reserved(size: number, step: number): number {
  return Math.ceil(size / step) * step;
}

function threadPathOf(frame: Rect, card: Rect): string {
  const from = { x: frame.x + frame.w, y: frame.y + BOARD_FRAME_HEADER_H / 2 };
  const to = { x: card.x, y: card.y + card.h / 2 };
  if (to.x >= from.x) {
    const reach = Math.max(160, (to.x - from.x) / 2);
    return `M ${from.x} ${from.y} C ${from.x + reach} ${from.y}, ${to.x - reach} ${to.y}, ${to.x} ${to.y}`;
  }
  // The card sits on an earlier frame of a shelf above: the thread rises from the frame's top.
  const fx = frame.x + frame.w / 2;
  const cx = card.x + card.w / 2;
  return `M ${fx} ${frame.y} C ${fx} ${frame.y - 260}, ${cx} ${card.y + card.h + 260}, ${cx} ${card.y + card.h}`;
}

/**
 * The board's auto-layout (UX spec §2.2–2.3): pure, so the same board gives the same rectangles and nothing is
 * stored. Frames sit on shelves in board order, left to right, a new shelf when the next would pass `shelfWidth`;
 * each reserves its room in fixed steps, so one more screen grows its frame in place and moves nothing else. Inside a
 * frame: device rows × state columns, light and dark of a state as one slot. A decision card pins to the first frame
 * that mentions it, the others get a thread; unmentioned decisions form the «Решения» column on the right. Units are
 * board pixels at 100 %.
 */
export function boardLayoutOf(board: DesignBoardDto, options: BoardLayoutOptions): BoardLayout {
  const ordered = boardOrderOf(board.features);
  const known = new Map(board.decisions.map((decision) => [decision.ref, decision]));
  const pinnedTo = new Map<string, number>();
  for (const feature of ordered) {
    for (const ref of feature.decisions) {
      if (known.has(ref) && !pinnedTo.has(ref)) pinnedTo.set(ref, feature.issue);
    }
  }
  const pinnedOf = (issue: number): DesignBoardDecisionDto[] =>
    [...pinnedTo].flatMap(([ref, owner]) => {
      const decision = known.get(ref);
      return owner === issue && decision !== undefined ? [decision] : [];
    });

  const frames: FrameLayout[] = [];
  const decisions: DecisionCardLayout[] = [];
  let x = 0;
  let y = 0;
  let shelfH = 0;
  let right = 0;
  ordered.forEach((feature, order) => {
    const pinned = pinnedOf(feature.issue);
    const draft = frameDraftOf(feature, options, pinned.length);
    const roomW = reserved(draft.w, RESERVE_W);
    if (x > 0 && x + roomW > options.shelfWidth) {
      x = 0;
      y += shelfH + FRAME_GAP_Y;
      shelfH = 0;
    }
    frames.push({
      x,
      y,
      w: draft.w,
      h: draft.h,
      feature,
      order,
      rounds: draft.rounds.map((round) => moveRound(round, x, y)),
      isExpanded: draft.isExpanded,
      hiddenRounds: draft.hiddenRounds,
      screenCount: feature.rounds.reduce(
        (sum, round) => sum + (round.frames?.length ?? round.screens.length),
        0,
      ),
      isLive: shownRoundsOf(feature)[0]?.frames != null,
      isDimmed: !isShown(feature, options.filter),
    });
    pinned.forEach((decision, i) => {
      decisions.push({
        x: x + draft.w - DECISION_W - PAD,
        y: y + BOARD_FRAME_HEADER_H + i * (DECISION_H + DECISION_GAP),
        w: DECISION_W,
        h: DECISION_H,
        decision,
        issue: feature.issue,
      });
    });
    right = Math.max(right, x + draft.w);
    x += roomW + FRAME_GAP_X;
    shelfH = Math.max(shelfH, reserved(draft.h, RESERVE_H));
  });

  const loose = board.decisions.filter((decision) => !pinnedTo.has(decision.ref));
  let decisionsColumn: Rect | null = null;
  if (loose.length > 0) {
    const colX = frames.length === 0 ? 0 : right + FRAME_GAP_X;
    const top = BOARD_FRAME_HEADER_H / 2;
    decisionsColumn = {
      x: colX,
      y: 0,
      w: DECISION_W + PAD * 2,
      h: top + loose.length * (DECISION_H + DECISION_GAP) + PAD,
    };
    loose.forEach((decision, i) => {
      decisions.push({
        x: colX + PAD,
        y: top + i * (DECISION_H + DECISION_GAP),
        w: DECISION_W,
        h: DECISION_H,
        decision,
        issue: null,
      });
    });
    right = colX + decisionsColumn.w;
  }

  const cards = new Map(decisions.map((card) => [card.decision.ref, card]));
  const threads: ThreadLayout[] = [];
  for (const frame of frames) {
    for (const ref of new Set(frame.feature.decisions)) {
      const card = cards.get(ref);
      if (card === undefined || card.issue === frame.feature.issue) continue;
      threads.push({
        key: `${ref}:${frame.feature.issue}`,
        ref,
        issue: frame.feature.issue,
        d: threadPathOf(frame, card),
      });
    }
  }

  const framesBottom = frames.reduce((max, frame) => Math.max(max, frame.y + frame.h), 0);
  const bottom = Math.max(framesBottom, decisionsColumn === null ? 0 : decisionsColumn.y + decisionsColumn.h);
  return { frames, decisions, threads, decisionsColumn, bounds: { x: 0, y: 0, w: right, h: bottom } };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** The smallest rectangle around `rects`; `null` for none. */
export function unionOf(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.w));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}
