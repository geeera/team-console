import { intersects, type Rect } from '@console/entities/design-board';

/** Where the board sits in the viewport: screen = board × k + (x, y). */
export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}

export interface Size {
  readonly w: number;
  readonly h: number;
}

/** The level of detail (spec §3): «Карта» blocks with names, «Обзор» images and live frames, «Детали» captions. */
export type Lod = 'map' | 'overview' | 'detail';

export const MIN_ZOOM = 0.04;
export const MAX_ZOOM = 3;
/** Above this the board is «Детали»: captions and chips are readable. */
export const DETAIL_ABOVE = 0.6;

/**
 * A frame's title in «Обзор», in board px: `canvas-frame.css` `.cf__title` is 3 × `--fs-md` (17 px since ADR 0017). Kept in step by
 * `camera.spec.ts`, which reads that rule.
 */
export const FRAME_TITLE_PX = 51;
/** The smallest size the kit sets text at (`--fs-2xs`): below it a title is a grey line, not words. */
export const SMALLEST_TEXT_PX = 12;
/**
 * Below this the board is «Карта»: no image or frame loads. #1518 (UX audit P3-6): raised from 0.2 to where a frame's
 * title reaches the kit's smallest text, so a far zoom shows «Карта»'s names, which read at any zoom, instead of
 * frames whose titles, chips and captions drew at 3–5 px.
 */
export const MAP_BELOW = SMALLEST_TEXT_PX / FRAME_TITLE_PX;
/**
 * The zoom below which a frame's title can no longer be read (#1423 S9b): where the title reaches the kit's smallest
 * text, about 24 % — the first zoom of «Обзор» since «Карта» ends there (#1518).
 */
export const READABLE_ZOOM = MAP_BELOW;

export function clampZoom(k: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

export function lodOf(k: number): Lod {
  return k < MAP_BELOW ? 'map' : k <= DETAIL_ABOVE ? 'overview' : 'detail';
}

/** The camera that fits `rect` into the viewport with `pad` pixels around it, centred. */
export function cameraFor(rect: Rect, viewport: Size, pad: number): Camera {
  const w = Math.max(1, viewport.w - pad * 2);
  const h = Math.max(1, viewport.h - pad * 2);
  const k = clampZoom(Math.min(w / Math.max(rect.w, 1), h / Math.max(rect.h, 1)));
  return { k, x: viewport.w / 2 - (rect.x + rect.w / 2) * k, y: viewport.h / 2 - (rect.y + rect.h / 2) * k };
}

/** Where `rect` lands on screen under `camera`. */
export function screenRectOf(rect: Rect, camera: Camera): Rect {
  return {
    x: rect.x * camera.k + camera.x,
    y: rect.y * camera.k + camera.y,
    w: rect.w * camera.k,
    h: rect.h * camera.k,
  };
}

/** The zooms, as parts of the plain fit, a corner-clear fit may step down through before it settles for the fewest. */
const CLEAR_FIT_SCALES = [1, 0.9, 0.8, 0.7, 0.6] as const;

/**
 * Fits `rect` like `cameraFor` while keeping `frames` out from under the chrome in the viewport's bottom-right
 * corner (`corner`: its size measured from the right and bottom edges, #1423 S8 D4). Frames beyond `rect` count too:
 * on a board the neighbours of the fitted ones are in view. It tries the plain fit, then the same rectangle placed at
 * the other edges, then at a slightly smaller zoom each time, and takes the first framing that keeps `rect` whole inside
 * the padding and no frame under the corner; when none does, the one with the fewest frames there.
 */
export function cameraClearOf(
  rect: Rect,
  viewport: Size,
  pad: number,
  corner: Size,
  frames: readonly Rect[],
): Camera {
  const whole = cameraFor(rect, viewport, pad);
  if (corner.w <= 0 || corner.h <= 0) return whole;
  const box: Rect = { x: viewport.w - corner.w, y: viewport.h - corner.h, w: corner.w, h: corner.h };
  const hits = (camera: Camera): number =>
    frames.filter((frame) => intersects(screenRectOf(frame, camera), box)).length;
  const fitsInside = (camera: Camera): boolean => {
    const r = screenRectOf(rect, camera);
    const slack = 0.5;
    return (
      r.x >= pad - slack &&
      r.y >= pad - slack &&
      r.x + r.w <= viewport.w - pad + slack &&
      r.y + r.h <= viewport.h - pad + slack
    );
  };
  let best = { camera: whole, hits: hits(whole) };
  if (best.hits === 0) return whole;
  for (const scale of CLEAR_FIT_SCALES) {
    const k = clampZoom(whole.k * scale);
    const w = rect.w * k;
    const h = rect.h * k;
    const lefts = [(viewport.w - w) / 2, pad, viewport.w - pad - w];
    const tops = [(viewport.h - h) / 2, pad, viewport.h - pad - h];
    for (const left of lefts) {
      for (const top of tops) {
        const camera = { k, x: left - rect.x * k, y: top - rect.y * k };
        if (!fitsInside(camera)) continue;
        const count = hits(camera);
        if (count === 0) return camera;
        if (count < best.hits) best = { camera, hits: count };
      }
    }
  }
  return best.camera;
}

/** Where `[left, right]` sits against `[0, span]`: `clean` also covers fully out, `both` spans past both edges
 * (panning can never clear it either way). */
function straddleOf(
  left: number,
  right: number,
  span: number,
  slack: number,
): 'clean' | 'left' | 'right' | 'both' {
  if (left < -slack && right > span + slack) return 'both';
  if (left < span - slack && right > span + slack) return 'right';
  if (left < -slack && right > slack) return 'left';
  return 'clean';
}

/**
 * Nudges a centred offset by the one pan that clears every straddling member of `frames` along this axis — past
 * the viewport edge it already crosses, never through the frame itself (#1527: a neighbour half inside the
 * canvas reads as cut, not as simply out of view). A frame already wholly in or out needs no pan and is not
 * counted; one that spans past both edges can never clear either way and is skipped outright. Several frames
 * that would need different pans have no single pan to clear them all, so the centred offset is kept rather than
 * clearing some at the cost of straddling by a different amount; so is a pan that would carry
 * `focusStart`/`focusSize` (already fully inside) out of the span, or that would take a frame the centred offset
 * already showed whole and leave it straddling instead (the one pan clears one problem, it must not make another).
 */
function clearedOfStraddlesAlong(
  offset: number,
  k: number,
  span: number,
  frames: readonly { readonly start: number; readonly size: number }[],
  focusStart: number,
  focusSize: number,
): number {
  const slack = 0.5;
  const edgesOf = (
    at: number,
    frame: { readonly start: number; readonly size: number },
  ): [number, number] => {
    const left = frame.start * k + at;
    return [left, left + frame.size * k];
  };
  const pans = new Set<number>();
  for (const frame of frames) {
    const [left, right] = edgesOf(offset, frame);
    const kind = straddleOf(left, right, span, slack);
    if (kind === 'right') pans.add(span - left);
    else if (kind === 'left') pans.add(-right);
  }
  if (pans.size !== 1) return offset;
  const [pan] = pans;
  const shifted = offset + (pan ?? 0);
  const [focusLeft, focusRight] = edgesOf(shifted, { start: focusStart, size: focusSize });
  if (!(focusLeft >= -slack && focusRight <= span + slack)) return offset;
  const stillClear = frames.every((frame) => {
    const wasClean = straddleOf(...edgesOf(offset, frame), span, slack) === 'clean';
    return !wasClean || straddleOf(...edgesOf(shifted, frame), span, slack) === 'clean';
  });
  return stillClear ? shifted : offset;
}

/**
 * The members of `frames` worth clearing a straddle for: inside `all`'s bounding box (so part of the group the
 * fallback meant to show, not some unrelated frame of the board merely peeking in at the edge, which a scrollable
 * canvas does all the time) and not `focus` itself — the fallback centres `focus` deliberately past the span
 * when it is larger than the viewport, which is not a straddle to clear (#1527).
 */
function neighboursOf(frames: readonly Rect[], all: Rect, focus: Rect): Rect[] {
  return frames.filter(
    (frame) =>
      intersects(frame, all) &&
      (frame.x !== focus.x || frame.y !== focus.y || frame.w !== focus.w || frame.h !== focus.h),
  );
}

/**
 * «Показать» (#1423 S9b, hub decision): every waiting frame, clear of the corner, when that view keeps titles readable
 * (`floor`). When clearing the corner would push it below the floor, the floor wins (titles stay words) — but every
 * waiting frame still wins over the corner dodge when the group fits the viewport at the floor on its own (#1527: the
 * corner-avoidance step that drops below the floor is not itself a reason to cut a frame the floor's plain fit would
 * have kept whole). Only when the group itself does not fit at the floor does a neighbour get cut, centred on `focus`
 * (the selected frame) instead. A focus larger than the viewport at the floor keeps its top-left corner (its number
 * and title) in view instead of its centre.
 */
export function cameraReadableOf(
  all: Rect,
  focus: Rect,
  viewport: Size,
  pad: number,
  corner: Size,
  frames: readonly Rect[],
  floor = READABLE_ZOOM,
): Camera {
  const clear = cameraClearOf(all, viewport, pad, corner, frames);
  if (clear.k >= floor) return clear;
  const k = floor;
  const fitsAtFloor = (rect: Rect): boolean =>
    rect.w * k <= viewport.w - pad * 2 + 0.5 && rect.h * k <= viewport.h - pad * 2 + 0.5;
  const target = fitsAtFloor(all) ? all : focus;
  const along = (start: number, size: number, room: number): number =>
    size * k <= room - pad * 2 ? room / 2 - (start + size / 2) * k : pad - start * k;
  return { k, x: along(target.x, target.w, viewport.w), y: along(target.y, target.h, viewport.h) };
}

/**
 * `camera`, panned so no member of `frames` inside `all`'s bounding box hangs half inside the viewport — pushed
 * past the edge it already crosses instead (#1527: a neighbour cut at the canvas edge reads as broken, not as
 * simply out of view, the way a scrollable canvas's other content at the edges does). Applied only to the open-time
 * fit (`cameraOpeningOf`), never to an explicit «Показать» (`cameraReadableOf` alone): a press of that button keeps
 * S9b's plain centring with a cut neighbour as the hub decided (#1519); only the passive opening, where the owner
 * chose nothing, must never land on a half-shown frame. A no-op once every member is already whole (`cameraClearOf`
 * already guarantees it) or the one that would be cut is `focus` itself (already deliberately past the span when it
 * alone is larger than the viewport).
 */
export function clearedOfPartialsOf(
  camera: Camera,
  viewport: Size,
  all: Rect,
  focus: Rect,
  frames: readonly Rect[],
): Camera {
  const neighbours = neighboursOf(frames, all, focus);
  if (neighbours.length === 0) return camera;
  const x = clearedOfStraddlesAlong(
    camera.x,
    camera.k,
    viewport.w,
    neighbours.map((frame) => ({ start: frame.x, size: frame.w })),
    focus.x,
    focus.w,
  );
  const y = clearedOfStraddlesAlong(
    camera.y,
    camera.k,
    viewport.h,
    neighbours.map((frame) => ({ start: frame.y, size: frame.h })),
    focus.y,
    focus.h,
  );
  return x === camera.x && y === camera.y ? camera : { ...camera, x, y };
}

/**
 * The desktop opening (#1523): the whole board, clear of the corner, while that view keeps titles readable
 * (`floor`). Under it a whole board is «Карта», whose names follow a frame's height and shrank to about 6 px on a
 * frame with no screens yet, so the opening is «Показать»'s view instead (`cameraReadableOf`): every frame of `all`
 * (the waiting ones, else the first) when they fit above the floor, otherwise the floor centred on `focus` — with no
 * other frame left hanging half inside the canvas (`clearedOfPartialsOf`, #1527).
 */
export function cameraOpeningOf(
  board: Rect,
  boardPad: number,
  all: Rect,
  focus: Rect,
  viewport: Size,
  pad: number,
  corner: Size,
  frames: readonly Rect[],
  floor = READABLE_ZOOM,
): Camera {
  const whole = cameraClearOf(board, viewport, boardPad, corner, frames);
  if (whole.k >= floor) return whole;
  const readable = cameraReadableOf(all, focus, viewport, pad, corner, frames, floor);
  return clearedOfPartialsOf(readable, viewport, all, focus, frames);
}

/** Zooms by `factor` keeping the board point under (cx, cy) in place: the cursor or the pinch centre. */
export function zoomedAt(camera: Camera, factor: number, cx: number, cy: number): Camera {
  const k = clampZoom(camera.k * factor);
  const ratio = k / camera.k;
  return { k, x: cx - (cx - camera.x) * ratio, y: cy - (cy - camera.y) * ratio };
}

/** The board rectangle the viewport shows. */
export function viewOf(camera: Camera, viewport: Size): Rect {
  return {
    x: -camera.x / camera.k,
    y: -camera.y / camera.k,
    w: viewport.w / camera.k,
    h: viewport.h / camera.k,
  };
}

/** The view grown by `margin` of itself on every side, so a pan never uncovers an empty frame. */
export function grown(rect: Rect, margin: number): Rect {
  return {
    x: rect.x - rect.w * margin,
    y: rect.y - rect.h * margin,
    w: rect.w * (1 + 2 * margin),
    h: rect.h * (1 + 2 * margin),
  };
}

/**
 * The smallest pan that brings `rect` into view with `pad` screen pixels to spare, the zoom unchanged: keyboard focus
 * keeps the focused screen in view without the board jumping to centre it.
 */
export function cameraShowing(camera: Camera, viewport: Size, rect: Rect, pad: number): Camera {
  const left = rect.x * camera.k + camera.x;
  const top = rect.y * camera.k + camera.y;
  const right = left + rect.w * camera.k;
  const bottom = top + rect.h * camera.k;
  const dx = left < pad ? pad - left : right > viewport.w - pad ? viewport.w - pad - right : 0;
  const dy = top < pad ? pad - top : bottom > viewport.h - pad ? viewport.h - pad - bottom : 0;
  return dx === 0 && dy === 0 ? camera : { ...camera, x: camera.x + dx, y: camera.y + dy };
}

/**
 * The live budget (addendum §2): of the candidates in view, the `max` nearest the viewport's centre get a live frame;
 * the rest draw their last snapshot. Nearest first, so the frames the owner looks at win.
 */
export function liveWithin<T extends Rect>(candidates: readonly T[], view: Rect, max: number): T[] {
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  const distance = (rect: Rect): number => Math.hypot(rect.x + rect.w / 2 - cx, rect.y + rect.h / 2 - cy);
  return candidates
    .filter((rect) => intersects(rect, view))
    .sort((a, b) => distance(a) - distance(b))
    .slice(0, max);
}
