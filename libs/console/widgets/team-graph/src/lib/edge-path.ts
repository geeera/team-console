import type { TeamGraphEdge, TeamGraphEdgeLook, TeamGraphText } from '@console/entities/team-graph';

/** A node's box relative to the graph's own top-left corner. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** An edge drawn: its SVG path and where its label sits. */
export interface EdgePath {
  readonly key: string;
  readonly d: string;
  readonly look: TeamGraphEdgeLook;
  readonly isDotted: boolean;
  readonly label: TeamGraphText | null;
  readonly labelX: number;
  readonly labelY: number;
  /** The label runs along a vertical curve (the rework edge of the top-to-bottom flow), so it is turned upright. */
  readonly isLabelUpright: boolean;
}

/** How far a rework curve swings outside the boxes it joins. */
const SWING = 28;

const r = Math.round;
const right = (box: Box): number => box.left + box.width;
const bottom = (box: Box): number => box.top + box.height;
const midX = (box: Box): number => box.left + box.width / 2;
const midY = (box: Box): number => box.top + box.height / 2;

const curve = (
  x1: number,
  y1: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  x2: number,
  y2: number,
) => `M${r(x1)},${r(y1)} C${r(c1x)},${r(c1y)} ${r(c2x)},${r(c2y)} ${r(x2)},${r(y2)}`;

/**
 * One edge between two measured boxes: forward edges leave the side facing the next box (right when the graph runs across, bottom
 * when it runs down), the rework edge swings under the gates or along the left side, and the run's
 * edge to the owner climbs from the orchestrator into the side of «Вы».
 */
export function edgePathOf(edge: TeamGraphEdge, from: Box, to: Box, isVertical: boolean): EdgePath {
  const base = {
    key: `${edge.from}-${edge.to}-${edge.kind}`,
    look: edge.look,
    isDotted: edge.isDotted,
    label: edge.label,
    isLabelUpright: false,
  };
  if (edge.kind === 'owner') {
    const x1 = midX(from);
    const y2 = midY(to);
    return { ...base, d: curve(x1, from.top, x1, y2, x1, y2, right(to), y2), labelX: 0, labelY: 0 };
  }
  if (edge.kind === 'back') {
    if (isVertical) {
      const xs = Math.min(from.left, to.left) - SWING;
      const y1 = midY(from);
      const y2 = midY(to);
      return {
        ...base,
        d: curve(from.left, y1, xs, y1, xs, y2, to.left, y2),
        labelX: r(xs + SWING / 4),
        labelY: r((y1 + y2) / 2),
        isLabelUpright: true,
      };
    }
    const x1 = midX(from);
    const x2 = midX(to);
    const ys = Math.max(bottom(from), bottom(to)) + SWING;
    return {
      ...base,
      d: curve(x1, bottom(from), x1, ys, x2, ys, x2, bottom(to)),
      labelX: r((x1 + x2) / 2),
      labelY: r(ys - SWING / 4),
    };
  }
  if (to.left >= right(from) - 1) {
    const x1 = right(from);
    const mid = (x1 + to.left) / 2;
    return {
      ...base,
      d: curve(x1, midY(from), mid, midY(from), mid, midY(to), to.left, midY(to)),
      labelX: 0,
      labelY: 0,
    };
  }
  if (bottom(to) <= from.top + 1) {
    const mid = (from.top + bottom(to)) / 2;
    return {
      ...base,
      d: curve(midX(from), from.top, midX(from), mid, midX(to), mid, midX(to), bottom(to)),
      labelX: 0,
      labelY: 0,
    };
  }
  const mid = (bottom(from) + to.top) / 2;
  return {
    ...base,
    d: curve(midX(from), bottom(from), midX(from), mid, midX(to), mid, midX(to), to.top),
    labelX: 0,
    labelY: 0,
  };
}
