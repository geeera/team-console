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
 * A frame's title in «Обзор», in board px: `canvas-frame.css` `.cf__title` is 3 × `--fs-md` (15 px). Kept in step by
 * `camera.spec.ts`, which reads that rule.
 */
export const FRAME_TITLE_PX = 45;
/** The smallest size the kit sets text at (`--fs-2xs`): below it a title is a grey line, not words. */
export const SMALLEST_TEXT_PX = 11;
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

/**
 * «Показать» (#1423 S9b, hub decision): every waiting frame, clear of the corner, when that view keeps titles readable
 * (`floor`); otherwise the floor itself, centred on `focus` (the selected frame) and letting its neighbours be cut
 * rather than shrinking below it. A focus larger than the viewport at the floor keeps its top-left corner (its
 * number and title) in view instead of its centre.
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
  const along = (start: number, size: number, room: number): number =>
    size * k <= room - pad * 2 ? room / 2 - (start + size / 2) * k : pad - start * k;
  return { k, x: along(focus.x, focus.w, viewport.w), y: along(focus.y, focus.h, viewport.h) };
}

/**
 * The desktop opening (#1523): the whole board, clear of the corner, while that view keeps titles readable
 * (`floor`). Under it a whole board is «Карта», whose names follow a frame's height and shrank to about 6 px on a
 * frame with no screens yet, so the opening is «Показать»'s view instead (`cameraReadableOf`): every frame of `all`
 * (the waiting ones, else the first) when they fit above the floor, otherwise the floor centred on `focus`.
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
  return whole.k >= floor ? whole : cameraReadableOf(all, focus, viewport, pad, corner, frames, floor);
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
