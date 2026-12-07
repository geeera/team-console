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
/** Below this the board is «Карта»: no image or frame loads. */
export const MAP_BELOW = 0.2;
/** Above this the board is «Детали»: captions and chips are readable. */
export const DETAIL_ABOVE = 0.6;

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
