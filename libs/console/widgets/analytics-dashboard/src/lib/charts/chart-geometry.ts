/**
 * Pure geometry of the analytics charts (#783 S3): everything is computed in the SVG's own units (a `viewBox` of a
 * fixed width), so the presenters only draw what this returns and the numbers are unit-tested here.
 */

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Which end of a bar is rounded: the data end (`right` for a horizontal bar, `top` for a column) or none. */
export type BarEnd = 'right' | 'top' | 'none';

const BAR_RADIUS = 4;
/** The surface gap between two touching segments of one stacked bar, taken out of the earlier one. */
export const SEGMENT_GAP = 2;
const NICE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

function fixed(value: number): string {
  return String(Math.round(value * 10) / 10);
}

/** A bar whose data end is rounded and whose baseline end is square; empty for a bar with no area. */
export function barPath(x: number, y: number, w: number, h: number, end: BarEnd): string {
  if (w <= 0 || h <= 0) {
    return '';
  }
  const r = Math.min(BAR_RADIUS, end === 'right' ? w / 2 : h / 2, end === 'right' ? h / 2 : w / 2);
  if (end === 'none' || r <= 0) {
    return `M${fixed(x)},${fixed(y)}h${fixed(w)}v${fixed(h)}h${fixed(-w)}Z`;
  }
  if (end === 'right') {
    return (
      `M${fixed(x)},${fixed(y)}h${fixed(w - r)}a${fixed(r)},${fixed(r)} 0 0 1 ${fixed(r)},${fixed(r)}` +
      `v${fixed(h - 2 * r)}a${fixed(r)},${fixed(r)} 0 0 1 ${fixed(-r)},${fixed(r)}h${fixed(-(w - r))}Z`
    );
  }
  return (
    `M${fixed(x)},${fixed(y + h)}v${fixed(-(h - r))}a${fixed(r)},${fixed(r)} 0 0 1 ${fixed(r)},${fixed(-r)}` +
    `h${fixed(w - 2 * r)}a${fixed(r)},${fixed(r)} 0 0 1 ${fixed(r)},${fixed(r)}v${fixed(h - r)}Z`
  );
}

/** The axis maximum: the next «round» number at or above `value` (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10ⁿ). */
export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 1;
  }
  const exp = 10 ** Math.floor(Math.log10(value));
  const step = NICE_STEPS.find((candidate) => value / exp <= candidate + 1e-9) ?? 10;
  return step * exp;
}

const ROUND_STEPS = [1, 2, 2.5, 5];
const TICK_DIVISIONS = [5, 4, 3, 2];

function isRoundStep(step: number): boolean {
  const exp = 10 ** Math.floor(Math.log10(step));
  return ROUND_STEPS.some((round) => Math.abs(step / exp - round) < 1e-9);
}

/**
 * Axis ticks from 0 to `max`, both included: the most divisions (5 down to 2) whose step is a round number
 * (1, 2, 2.5 or 5 × 10ⁿ), so the last tick is always the end of the plot and every label reads cleanly.
 */
export function axisTicksOf(max: number): readonly number[] {
  const divisions = TICK_DIVISIONS.find((count) => isRoundStep(max / count)) ?? 1;
  // toPrecision drops the float noise (0.3 / 3 = 0.09999…) so a label never reads «0,09999».
  return Array.from({ length: divisions + 1 }, (_, k) => Number(((max * k) / divisions).toPrecision(12)));
}

/** Every label up to `max` buckets; past that every other one, always keeping the latest. */
export function isAxisLabelShown(index: number, count: number, max: number): boolean {
  return count <= max || index % 2 === (count - 1) % 2;
}

export interface LinePath {
  /** One sub-path per run of known values: a `null` bucket is a gap, never a zero. */
  readonly line: string;
  /** The area under each run, closed on the baseline. */
  readonly area: string;
  readonly points: readonly (Point | null)[];
  /** The last known point, where the end label and the dot go. */
  readonly end: Point | null;
}

export interface LineBox {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  /** The value at the top of the plot; the bottom is 0, or `min` when given. */
  readonly max: number;
  readonly min?: number;
}

/** A line over equally spaced buckets, values clamped to the box. */
export function linePathOf(values: readonly (number | null)[], box: LineBox): LinePath {
  const min = box.min ?? 0;
  const span = box.max - min || 1;
  const base = box.height - box.bottom;
  const plotW = box.width - box.left - box.right;
  const steps = Math.max(values.length - 1, 1);
  const points = values.map((value, i): Point | null => {
    if (value === null) {
      return null;
    }
    const clamped = Math.min(Math.max(value, min), box.max);
    return {
      x: box.left + (values.length === 1 ? plotW : (plotW * i) / steps),
      y: base - ((base - box.top) * (clamped - min)) / span,
    };
  });
  const runs: Point[][] = [];
  let run: Point[] = [];
  for (const point of points) {
    if (point === null) {
      if (run.length > 0) {
        runs.push(run);
      }
      run = [];
    } else {
      run.push(point);
    }
  }
  if (run.length > 0) {
    runs.push(run);
  }
  const lineOf = (pts: readonly Point[]): string =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${fixed(p.x)},${fixed(p.y)}`).join('');
  const line = runs.map(lineOf).join('');
  const area = runs
    .map((pts) => {
      const first = pts[0];
      const last = pts[pts.length - 1];
      return first === undefined || last === undefined
        ? ''
        : `${lineOf(pts)}L${fixed(last.x)},${fixed(base)}L${fixed(first.x)},${fixed(base)}Z`;
    })
    .join('');
  const known = points.filter((p): p is Point => p !== null);
  return { line, area, points, end: known[known.length - 1] ?? null };
}

/** A sparkline in a `width × height` box, scaled to its own range (with 0 kept in view). */
export function sparkOf(values: readonly (number | null)[], width: number, height: number): LinePath {
  const known = values.filter((value): value is number => value !== null);
  const max = Math.max(...known, 0);
  const min = Math.min(...known, 0);
  return linePathOf(values, {
    width,
    height,
    top: 4,
    bottom: 2,
    left: 0,
    right: 0,
    max: max === min ? min + 1 : max,
    min,
  });
}

export interface StageSegment {
  readonly x: number;
  readonly w: number;
  readonly d: string;
  /** The series this segment belongs to (its position in the row's values). */
  readonly series: number;
}

export interface StageRow {
  readonly y: number;
  readonly midY: number;
  readonly segments: readonly StageSegment[];
  readonly total: number;
  /** Where the bar ends, for the value label after it. */
  readonly endX: number;
}

export interface StageBarsBox {
  readonly width: number;
  readonly labelW: number;
  readonly valueW: number;
  readonly rowH: number;
  readonly barH: number;
  readonly top: number;
}

export interface StageBarsGeometry {
  readonly rows: readonly StageRow[];
  readonly ticks: readonly { readonly x: number; readonly value: number }[];
  /** Where the tick labels go, below the last row. */
  readonly axisY: number;
  readonly height: number;
  readonly plotW: number;
}

/** Horizontal bars stacked by series (wait · build · review), one row per bucket, on a shared «nice» scale. */
export function stageBarsOf(rows: readonly (readonly number[])[], box: StageBarsBox): StageBarsGeometry {
  const plotW = box.width - box.labelW - box.valueW;
  const totals = rows.map((values) => values.reduce((sum, value) => sum + Math.max(0, value), 0));
  const max = niceMax(Math.max(...totals, 0));
  const scale = (value: number): number => (value / max) * plotW;
  const geometry = rows.map((values, i): StageRow => {
    const y = box.top + i * box.rowH;
    const lastShown = values.reduce((last, value, idx) => (value > 0 ? idx : last), -1);
    let x = box.labelW;
    const segments: StageSegment[] = [];
    values.forEach((value, series) => {
      if (value <= 0) {
        return;
      }
      const full = scale(value);
      const isLast = series === lastShown;
      const w = isLast ? full : Math.max(0, full - SEGMENT_GAP);
      segments.push({ x, w, d: barPath(x, y, w, box.barH, isLast ? 'right' : 'none'), series });
      x += full;
    });
    const total = totals[i] ?? 0;
    return { y, midY: y + box.barH / 2, segments, total, endX: box.labelW + scale(total) };
  });
  const ticks = axisTicksOf(max).map((value) => ({
    x: box.labelW + scale(value),
    value,
  }));
  const axisY = box.top + rows.length * box.rowH + 4;
  return { rows: geometry, ticks, axisY, height: axisY + 14, plotW };
}

export interface ColumnInput {
  readonly value: number;
  /** An outlined segment on top (carried-over items); 0 for none. */
  readonly outline: number;
}

export interface ColumnGeometry {
  readonly cx: number;
  readonly d: string;
  readonly outline: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null;
  /** Where the value label sits, above the column. */
  readonly capY: number;
  readonly hitX: number;
  readonly hitW: number;
}

export interface ColumnBox {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly bottom: number;
  readonly maxColW: number;
}

export interface ColumnsGeometry {
  readonly columns: readonly ColumnGeometry[];
  readonly base: number;
  readonly max: number;
}

/** Columns over equal bands, each the value plus an outlined segment on top of it. */
export function columnsOf(inputs: readonly ColumnInput[], box: ColumnBox): ColumnsGeometry {
  const base = box.height - box.bottom;
  const band = box.width / Math.max(inputs.length, 1);
  const colW = Math.min(box.maxColW, band * 0.5);
  const max = niceMax(Math.max(...inputs.map((input) => input.value + input.outline), 1));
  const scale = (value: number): number => ((base - box.top) * value) / max;
  const columns = inputs.map((input, i): ColumnGeometry => {
    const cx = band * i + band / 2;
    const x = cx - colW / 2;
    const h = scale(input.value);
    const y = base - h;
    const outlineH = scale(input.outline);
    const hasOutline = input.outline > 0;
    // The outline sits a gap above the solid part and is inset by half its stroke, so the stroke stays inside.
    const outline = hasOutline
      ? { x: x + 0.75, y: y - outlineH - SEGMENT_GAP + 0.75, w: colW - 1.5, h: Math.max(0, outlineH - 1.5) }
      : null;
    return {
      cx,
      d: barPath(x, y, colW, h, hasOutline ? 'none' : 'top'),
      outline,
      capY: y - (hasOutline ? outlineH + SEGMENT_GAP : 0) - 6,
      hitX: cx - band / 2,
      hitW: band,
    };
  });
  return { columns, base, max };
}

const MAX_TICK_DIGITS = 3;

function decimalsOf(value: number): number {
  const text = String(Number(value.toPrecision(12)));
  if (text.includes('e')) {
    return MAX_TICK_DIGITS;
  }
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

/**
 * The fraction digits that keep every tick label distinct (#1221): the step's own precision, so a 0.05 step reads
 * «0,05 · 0,1 · 0,15», never «0,1 · 0,1 · 0,2». Capped at three.
 */
export function tickDigitsOf(ticks: readonly number[]): number {
  return Math.min(MAX_TICK_DIGITS, Math.max(0, ...ticks.map(decimalsOf)));
}

/**
 * Where two end labels go when their points are closer than `gap`: pushed apart around their middle, so «p90 14» and
 * «медиана 3» never overlap. Labels already apart stay at their points. With `within` (the plot's top and bottom), a
 * pair pushed past an edge moves back inside it as one, still `gap` apart (#1649: both at 0 fell onto the axis dates).
 */
export function spreadPair(
  a: number,
  b: number,
  gap: number,
  within?: readonly [number, number],
): readonly [number, number] {
  if (Math.abs(a - b) >= gap) {
    return [a, b];
  }
  const half = gap / 2;
  const middle =
    within === undefined ? (a + b) / 2 : Math.min(Math.max((a + b) / 2, within[0] + half), within[1] - half);
  return a <= b ? [middle - half, middle + half] : [middle + half, middle - half];
}

export interface StackSegment {
  readonly d: string;
  /** The series this segment belongs to (its position in the column's values). */
  readonly series: number;
}

export interface StackedColumn {
  readonly cx: number;
  readonly segments: readonly StackSegment[];
  readonly total: number;
  /** Where the total sits, above the column. */
  readonly capY: number;
  readonly hitX: number;
  readonly hitW: number;
}

export interface StackedColumnsBox {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly bottom: number;
  /** Room for the value axis on the left. */
  readonly left: number;
  readonly maxColW: number;
}

export interface StackedColumnsGeometry {
  readonly columns: readonly StackedColumn[];
  readonly base: number;
  readonly ticks: readonly { readonly y: number; readonly value: number }[];
}

/**
 * Columns stacked by series from the baseline up (spend by family per bucket, #783 Расходы), on a shared «nice»
 * scale with value ticks. Only the top segment is rounded; each lower one gives up a gap to the one above it.
 */
export function stackedColumnsOf(
  stacks: readonly (readonly number[])[],
  box: StackedColumnsBox,
): StackedColumnsGeometry {
  const base = box.height - box.bottom;
  const plotW = box.width - box.left;
  const band = plotW / Math.max(stacks.length, 1);
  const colW = Math.min(box.maxColW, band * 0.5);
  const totals = stacks.map((values) => values.reduce((sum, value) => sum + Math.max(0, value), 0));
  const max = niceMax(Math.max(...totals, 0));
  const scale = (value: number): number => ((base - box.top) * value) / max;
  const columns = stacks.map((values, i): StackedColumn => {
    const cx = box.left + band * i + band / 2;
    const x = cx - colW / 2;
    const topShown = values.reduce((last, value, idx) => (value > 0 ? idx : last), -1);
    let bottom = base;
    const segments: StackSegment[] = [];
    values.forEach((value, series) => {
      if (value <= 0) {
        return;
      }
      const full = scale(value);
      const isTop = series === topShown;
      const h = isTop ? full : Math.max(0, full - SEGMENT_GAP);
      segments.push({ d: barPath(x, bottom - full + (full - h), colW, h, isTop ? 'top' : 'none'), series });
      bottom -= full;
    });
    const total = totals[i] ?? 0;
    return { cx, segments, total, capY: base - scale(total) - 6, hitX: cx - band / 2, hitW: band };
  });
  const ticks = axisTicksOf(max).map((value) => ({ value, y: base - scale(value) }));
  return { columns, base, ticks };
}

/** Steps of the load strip above «none»: each a quarter of the hour. */
export const HEAT_STEPS = 4;
const MINUTES_PER_HOUR = 60;

/** Busy minutes in one hour (0–60) as a step of the load strip: 0 for none, then 1–4 by quarter of the hour. */
export function heatStepOf(minutes: number): number {
  if (!(minutes > 0)) {
    return 0;
  }
  return Math.min(HEAT_STEPS, Math.ceil((minutes / MINUTES_PER_HOUR) * HEAT_STEPS));
}
