// #780 prototype: the board's auto-layout (UX spec §2.2–2.3). Pure: the same board gives the same rectangles, so
// nothing is stored and a new screen only adds a slot. Units are board pixels at 100 %.

import type {
  BoardData,
  BoardDecision,
  BoardFeature,
  BoardRound,
  BoardScreen,
  Device,
  Theme,
} from './canvas.model';

export type ThemeMode = Theme | 'both';
export type FeatureFilter = 'all' | 'waiting' | 'inWork' | 'merged';

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface SlotLayout extends Rect {
  readonly key: string;
  readonly device: Device;
  readonly state: string;
  /** The screen drawn on top, by the theme mode; `null` leaves a dotted «нет экрана» slot. */
  readonly front: BoardScreen | null;
  /** The other theme, drawn offset behind in «Оба». */
  readonly back: BoardScreen | null;
  /** The front screen is the other theme because the chosen one does not exist. */
  readonly isFallback: boolean;
  readonly isPicked: boolean;
}

export interface ColumnLayout extends Rect {
  readonly state: string;
  readonly label: string;
  readonly isPicked: boolean;
}

export interface RowLabel extends Rect {
  readonly device: Device;
}

export interface RoundLayout extends Rect {
  readonly round: BoardRound;
  readonly index: number;
  readonly columns: readonly ColumnLayout[];
  readonly rows: readonly RowLabel[];
  readonly slots: readonly SlotLayout[];
}

export interface DecisionCardLayout extends Rect {
  readonly decision: BoardDecision;
  /** The frame it is pinned to; `null` in the «Решения» column. */
  readonly issue: number | null;
}

export interface ThreadLayout {
  readonly key: string;
  readonly ref: string;
  readonly issue: number;
  readonly d: string;
}

export interface FrameLayout extends Rect {
  readonly feature: BoardFeature;
  readonly order: number;
  readonly rounds: readonly RoundLayout[];
  readonly isExpanded: boolean;
  readonly hiddenRounds: number;
  readonly screenCount: number;
  readonly isDimmed: boolean;
}

export interface BoardLayout {
  readonly frames: readonly FrameLayout[];
  readonly decisions: readonly DecisionCardLayout[];
  readonly threads: readonly ThreadLayout[];
  readonly decisionsColumn: Rect | null;
  readonly bounds: Rect;
}

export interface LayoutOptions {
  readonly themeMode: ThemeMode;
  readonly expanded: ReadonlySet<number>;
  readonly filter: FeatureFilter;
  readonly lang: 'ru' | 'en';
  /** The widest a shelf of frames may grow before the next one starts (narrower on the phone). */
  readonly shelfWidth: number;
}

export const SLOT = {
  mac: { w: 320, h: 208 },
  phone: { w: 112, h: 243 },
} as const;
const COL_GAP = 28;
const NARROW_COL = 132;
const ROW_LABEL_W = 76;
const PAD = 32;
const HEADER_H = 184;
const STATE_HEAD_H = 34;
const CAPTION_H = 26;
const ROW_GAP = 30;
const BAND_GAP = 40;
const MAX_COLS = 9;
const ROUND_GAP = 56;
const MIN_ROUND_W = 1240;
const DECISION_W = 248;
const DECISION_H = 112;
const DECISION_GAP = 18;
const FRAME_GAP_X = 160;
const FRAME_GAP_Y = 200;
const EMPTY_FRAME = { w: 960, h: 420 };

const STAMP_RANK: Readonly<Record<string, number>> = { awaiting: 0, approved: 2, merged: 3 };

function isShown(feature: BoardFeature, filter: FeatureFilter): boolean {
  switch (filter) {
    case 'waiting':
      return feature.stamp === 'awaiting';
    case 'merged':
      return feature.stamp === 'merged';
    case 'inWork':
      return feature.stamp !== 'merged';
    default:
      return true;
  }
}

/** «Ждут утверждения» first, then open, approved and merged; newest issue first inside each. */
export function boardOrderOf(features: readonly BoardFeature[]): BoardFeature[] {
  return [...features].sort(
    (a, b) => (STAMP_RANK[a.stamp ?? ''] ?? 1) - (STAMP_RANK[b.stamp ?? ''] ?? 1) || b.issue - a.issue,
  );
}

function pick(
  screens: readonly BoardScreen[],
  mode: ThemeMode,
): Pick<SlotLayout, 'front' | 'back' | 'isFallback'> {
  const light = screens.find((screen) => screen.theme === 'light') ?? null;
  const dark = screens.find((screen) => screen.theme === 'dark') ?? null;
  if (mode === 'both') {
    return { front: light ?? dark, back: light !== null ? dark : null, isFallback: false };
  }
  const wanted = mode === 'light' ? light : dark;
  const other = mode === 'light' ? dark : light;
  return { front: wanted ?? other, back: null, isFallback: wanted === null && other !== null };
}

function roundLayoutOf(round: BoardRound, index: number, top: number, options: LayoutOptions): RoundLayout {
  const states: string[] = [];
  const labels = new Map<string, string>();
  for (const device of ['mac', 'phone'] as const) {
    for (const screen of round.screens) {
      if (screen.device === device && !labels.has(screen.state)) {
        states.push(screen.state);
        labels.set(screen.state, screen.stateLabel[options.lang]);
      }
    }
  }
  const devices = (['mac', 'phone'] as const).filter((device) =>
    round.screens.some((screen) => screen.device === device),
  );
  const colW = devices.includes('mac') ? SLOT.mac.w : NARROW_COL;
  const bands = Math.max(1, Math.ceil(states.length / MAX_COLS));
  const perBand = Math.min(states.length, MAX_COLS);
  const rowH = (device: Device): number => SLOT[device].h + CAPTION_H;
  const bandH = STATE_HEAD_H + devices.reduce((sum, device) => sum + rowH(device) + ROW_GAP, 0);
  const columns: ColumnLayout[] = [];
  const slots: SlotLayout[] = [];
  const rows: RowLabel[] = [];
  const left = PAD + ROW_LABEL_W;
  states.forEach((state, i) => {
    const band = Math.floor(i / MAX_COLS);
    const col = i % MAX_COLS;
    const x = left + col * (colW + COL_GAP);
    const bandTop = top + band * (bandH + BAND_GAP);
    const isPicked = round.picked !== null && state.startsWith(round.picked.replace(/^\d+-/, ''));
    columns.push({
      x,
      y: bandTop,
      w: colW,
      h: STATE_HEAD_H,
      state,
      label: labels.get(state) ?? state,
      isPicked,
    });
    let y = bandTop + STATE_HEAD_H;
    for (const device of devices) {
      const size = SLOT[device];
      const screens = round.screens.filter((screen) => screen.state === state && screen.device === device);
      slots.push({
        key: `${round.id}:${state}:${device}`,
        x: x + (colW - size.w) / 2,
        y,
        w: size.w,
        h: size.h,
        device,
        state,
        isPicked,
        ...(screens.length === 0
          ? { front: null, back: null, isFallback: false }
          : pick(screens, options.themeMode)),
      });
      y += rowH(device) + ROW_GAP;
    }
  });
  for (let band = 0; band < bands; band += 1) {
    let y = top + band * (bandH + BAND_GAP) + STATE_HEAD_H;
    for (const device of devices) {
      rows.push({ x: PAD, y, w: ROW_LABEL_W - 12, h: SLOT[device].h, device });
      y += rowH(device) + ROW_GAP;
    }
  }
  // A one-state round still needs room for the frame header (title, stamp, link chips).
  const w = Math.max(MIN_ROUND_W, left + perBand * colW + Math.max(0, perBand - 1) * COL_GAP + PAD);
  const h = bands * bandH + (bands - 1) * BAND_GAP;
  return { x: 0, y: top, w, h, round, index, columns, rows, slots };
}

interface FrameDraft {
  readonly feature: BoardFeature;
  readonly rounds: RoundLayout[];
  readonly w: number;
  readonly h: number;
  readonly isExpanded: boolean;
}

function frameDraftOf(feature: BoardFeature, options: LayoutOptions, pinned: number): FrameDraft {
  const isExpanded = options.expanded.has(feature.issue) && feature.rounds.length > 1;
  const shown = isExpanded ? feature.rounds : feature.rounds.slice(0, 1);
  const rounds: RoundLayout[] = [];
  let top = HEADER_H;
  shown.forEach((round, index) => {
    const layout = roundLayoutOf(round, index, top, options);
    rounds.push(layout);
    top += layout.h + ROUND_GAP;
  });
  const decisionsW = pinned > 0 ? DECISION_W + PAD : 0;
  const contentW = rounds.reduce((max, round) => Math.max(max, round.w), 0);
  const decisionsH = pinned * (DECISION_H + DECISION_GAP);
  if (rounds.length === 0) {
    return { feature, rounds, w: EMPTY_FRAME.w + decisionsW, h: EMPTY_FRAME.h, isExpanded };
  }
  const h = Math.max(top - ROUND_GAP + PAD, HEADER_H + decisionsH + PAD);
  return { feature, rounds, w: contentW + decisionsW, h, isExpanded };
}

function shiftRound(round: RoundLayout, dx: number, dy: number): RoundLayout {
  const move = <T extends Rect>(rect: T): T => ({ ...rect, x: rect.x + dx, y: rect.y + dy });
  return {
    ...move(round),
    columns: round.columns.map(move),
    rows: round.rows.map(move),
    slots: round.slots.map(move),
  };
}

/** Shelf packing: frames left to right in board order, a new shelf when the next would pass `shelfWidth`. */
export function boardLayoutOf(board: BoardData, options: LayoutOptions): BoardLayout {
  const ordered = boardOrderOf(board.features);
  const pinnedTo = new Map<string, number>();
  for (const feature of ordered) {
    for (const ref of feature.decisions) {
      if (!pinnedTo.has(ref)) {
        pinnedTo.set(ref, feature.issue);
      }
    }
  }
  const pinnedCount = (issue: number): number =>
    [...pinnedTo.values()].filter((value) => value === issue).length;

  const frames: FrameLayout[] = [];
  const decisions: DecisionCardLayout[] = [];
  let x = 0;
  let y = 0;
  let shelfH = 0;
  let maxRight = 0;
  ordered.forEach((feature, order) => {
    const draft = frameDraftOf(feature, options, pinnedCount(feature.issue));
    if (x > 0 && x + draft.w > options.shelfWidth) {
      x = 0;
      y += shelfH + FRAME_GAP_Y;
      shelfH = 0;
    }
    const rounds = draft.rounds.map((round) => shiftRound(round, x, y));
    const screenCount = feature.rounds.reduce((sum, round) => sum + round.screens.length, 0);
    frames.push({
      x,
      y,
      w: draft.w,
      h: draft.h,
      feature,
      order,
      rounds,
      isExpanded: draft.isExpanded,
      hiddenRounds: draft.isExpanded ? 0 : Math.max(0, feature.rounds.length - 1),
      screenCount,
      isDimmed: !isShown(feature, options.filter),
    });
    let dy = HEADER_H;
    for (const [ref, issue] of pinnedTo) {
      const decision = board.decisions.find((item) => item.ref === ref);
      if (issue === feature.issue && decision !== undefined) {
        decisions.push({
          x: x + draft.w - DECISION_W - PAD,
          y: y + dy,
          w: DECISION_W,
          h: DECISION_H,
          decision,
          issue,
        });
        dy += DECISION_H + DECISION_GAP;
      }
    }
    x += draft.w + FRAME_GAP_X;
    maxRight = Math.max(maxRight, x - FRAME_GAP_X);
    shelfH = Math.max(shelfH, draft.h);
  });

  const loose = board.decisions.filter((decision) => !pinnedTo.has(decision.ref));
  let decisionsColumn: Rect | null = null;
  if (loose.length > 0) {
    const colX = maxRight + FRAME_GAP_X;
    const colH = HEADER_H / 2 + loose.length * (DECISION_H + DECISION_GAP) + PAD;
    decisionsColumn = { x: colX, y: 0, w: DECISION_W + PAD * 2, h: colH };
    loose.forEach((decision, i) => {
      decisions.push({
        x: colX + PAD,
        y: HEADER_H / 2 + i * (DECISION_H + DECISION_GAP),
        w: DECISION_W,
        h: DECISION_H,
        decision,
        issue: null,
      });
    });
    maxRight = colX + decisionsColumn.w;
  }

  // A decision referenced by more frames than the one it is pinned to gets a thread to each of them.
  const threads: ThreadLayout[] = [];
  for (const frame of frames) {
    for (const ref of frame.feature.decisions) {
      const card = decisions.find((item) => item.decision.ref === ref);
      if (card === undefined || card.issue === frame.feature.issue) {
        continue;
      }
      const from = { x: frame.x + frame.w, y: frame.y + HEADER_H / 2 };
      const to = { x: card.x, y: card.y + card.h / 2 };
      const reach = Math.max(160, Math.abs(to.x - from.x) / 2);
      const d =
        to.x >= from.x
          ? `M ${from.x} ${from.y} C ${from.x + reach} ${from.y}, ${to.x - reach} ${to.y}, ${to.x} ${to.y}`
          : `M ${frame.x + frame.w / 2} ${frame.y} C ${frame.x + frame.w / 2} ${frame.y - 260}, ${card.x + card.w / 2} ${card.y + card.h + 260}, ${card.x + card.w / 2} ${card.y + card.h}`;
      threads.push({ key: `${ref}:${frame.feature.issue}`, ref, issue: frame.feature.issue, d });
    }
  }

  const bottom = Math.max(y + shelfH, decisionsColumn === null ? 0 : decisionsColumn.y + decisionsColumn.h);
  return { frames, decisions, threads, decisionsColumn, bounds: { x: 0, y: 0, w: maxRight, h: bottom } };
}

export function frameHeaderHeight(): number {
  return HEADER_H;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
