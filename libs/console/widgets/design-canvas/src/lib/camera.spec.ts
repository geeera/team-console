import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cameraClearOf,
  cameraFor,
  cameraOpeningOf,
  cameraReadableOf,
  cameraShowing,
  clampZoom,
  liveWithin,
  FRAME_TITLE_PX,
  lodOf,
  MAP_BELOW,
  MAX_ZOOM,
  MIN_ZOOM,
  READABLE_ZOOM,
  screenRectOf,
  SMALLEST_TEXT_PX,
  viewOf,
  zoomedAt,
} from './camera';

const VIEWPORT = { w: 1000, h: 600 };

describe('camera', () => {
  it('fits a rectangle centred with the padding around it', () => {
    const camera = cameraFor({ x: 100, y: 100, w: 1800, h: 400 }, VIEWPORT, 50);
    expect(camera.k).toBeCloseTo(0.5);
    const view = viewOf(camera, VIEWPORT);
    expect(view.x + view.w / 2).toBeCloseTo(1000);
    expect(view.y + view.h / 2).toBeCloseTo(300);
  });

  it('keeps the zoom between its limits', () => {
    expect(clampZoom(100)).toBe(MAX_ZOOM);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(cameraFor({ x: 0, y: 0, w: 1, h: 1 }, VIEWPORT, 0).k).toBe(MAX_ZOOM);
  });

  it('zooms around the cursor: the board point under it stays put', () => {
    const before = { x: 30, y: -40, k: 0.5 };
    const after = zoomedAt(before, 2, 400, 300);
    expect(after.k).toBe(1);
    const boardX = (400 - before.x) / before.k;
    expect(boardX * after.k + after.x).toBeCloseTo(400);
  });

  it('names the level of detail by zoom: «Карта», «Обзор», «Детали»', () => {
    expect(lodOf(0.1)).toBe('map');
    // #1518: below the readable zoom (~24 %) it is «Карта», not frames whose words draw at 3–5 px.
    expect(lodOf(0.22)).toBe('map');
    expect(lodOf(0.3)).toBe('overview');
    expect(lodOf(0.6)).toBe('overview');
    expect(lodOf(0.9)).toBe('detail');
  });

  it('pans only as far as needed to show a focused rectangle, and not at all when it is in view', () => {
    const camera = { x: 0, y: 0, k: 1 };
    expect(cameraShowing(camera, VIEWPORT, { x: 100, y: 100, w: 50, h: 50 }, 10)).toBe(camera);
    expect(cameraShowing(camera, VIEWPORT, { x: 1100, y: 100, w: 50, h: 50 }, 10)).toEqual({
      x: -160,
      y: 0,
      k: 1,
    });
    expect(cameraShowing(camera, VIEWPORT, { x: 100, y: -80, w: 50, h: 50 }, 10)).toEqual({
      x: 0,
      y: 90,
      k: 1,
    });
  });

  it('gives the live budget to the rectangles in view nearest the centre', () => {
    const view = { x: 0, y: 0, w: 1000, h: 1000 };
    const at = (x: number, y: number) => ({ x, y, w: 10, h: 10, id: `${x},${y}` });
    const chosen = liveWithin([at(0, 0), at(495, 495), at(2000, 0), at(400, 500), at(900, 900)], view, 2);
    expect(chosen.map((item) => item.id)).toEqual(['495,495', '400,500']);
  });

  describe('cameraClearOf (#1423 S8 D4)', () => {
    const CORNER = { w: 240, h: 160 };
    const cornerBox = { x: VIEWPORT.w - CORNER.w, y: VIEWPORT.h - CORNER.h, w: CORNER.w, h: CORNER.h };
    const under = (
      frame: { x: number; y: number; w: number; h: number },
      camera: { x: number; y: number; k: number },
    ) => {
      const r = screenRectOf(frame, camera);
      return (
        r.x < cornerBox.x + cornerBox.w &&
        r.x + r.w > cornerBox.x &&
        r.y < cornerBox.y + cornerBox.h &&
        r.y + r.h > cornerBox.y
      );
    };

    it('keeps the plain fit when no frame reaches the corner', () => {
      const rect = { x: 0, y: 0, w: 100, h: 400 };
      expect(cameraClearOf(rect, VIEWPORT, 20, CORNER, [rect])).toEqual(cameraFor(rect, VIEWPORT, 20));
    });

    it('moves a wide board up out of the corner when its frames would sit under it', () => {
      const frames = [
        { x: 0, y: 0, w: 900, h: 260 },
        { x: 1000, y: 0, w: 900, h: 260 },
        { x: 0, y: 300, w: 900, h: 260 },
        { x: 1000, y: 300, w: 900, h: 260 },
      ];
      const rect = { x: 0, y: 0, w: 1900, h: 560 };
      expect(frames.some((frame) => under(frame, cameraFor(rect, VIEWPORT, 20)))).toBe(true);
      const camera = cameraClearOf(rect, VIEWPORT, 20, CORNER, frames);
      expect(frames.filter((frame) => under(frame, camera))).toEqual([]);
    });

    it("clears frames outside the fitted rectangle too, here by leaving the corner's columns", () => {
      const top = [
        { x: 0, y: 0, w: 400, h: 300 },
        { x: 500, y: 0, w: 400, h: 300 },
      ];
      const below = [
        { x: 0, y: 400, w: 400, h: 300 },
        { x: 500, y: 400, w: 400, h: 300 },
      ];
      const camera = cameraClearOf({ x: 0, y: 0, w: 900, h: 300 }, VIEWPORT, 20, CORNER, [...top, ...below]);
      expect([...top, ...below].filter((frame) => under(frame, camera))).toEqual([]);
    });

    it('steps the zoom down and moves the rectangle when its neighbours would sit under the corner', () => {
      // A wide fitted row with a second row below it reaching past the right edge, as on a board.
      const row = [
        { x: 0, y: 0, w: 900, h: 300 },
        { x: 1000, y: 0, w: 900, h: 300 },
      ];
      const below = [
        { x: 0, y: 400, w: 900, h: 300 },
        { x: 1000, y: 400, w: 900, h: 300 },
        { x: 2000, y: 400, w: 900, h: 300 },
      ];
      const rect = { x: 0, y: 0, w: 1900, h: 300 };
      const frames = [...row, ...below];
      expect(frames.some((frame) => under(frame, cameraFor(rect, VIEWPORT, 20)))).toBe(true);
      const camera = cameraClearOf(rect, VIEWPORT, 20, CORNER, frames);
      expect(frames.filter((frame) => under(frame, camera))).toEqual([]);
      const fitted = screenRectOf(rect, camera);
      expect(fitted.x).toBeGreaterThanOrEqual(19.5);
      expect(fitted.x + fitted.w).toBeLessThanOrEqual(VIEWPORT.w - 19.5);
    });

    it('without a corner to keep clear it is the plain fit', () => {
      const rect = { x: 0, y: 0, w: 1900, h: 560 };
      expect(cameraClearOf(rect, VIEWPORT, 20, { w: 0, h: 0 }, [rect])).toEqual(
        cameraFor(rect, VIEWPORT, 20),
      );
    });
  });

  describe('cameraReadableOf (#1423 S9b)', () => {
    const NO_CORNER = { w: 0, h: 0 };

    it('fits every waiting frame when that view stays at or above the readable floor', () => {
      const frames = [
        { x: 0, y: 0, w: 900, h: 400 },
        { x: 1000, y: 0, w: 900, h: 400 },
      ];
      const all = { x: 0, y: 0, w: 1900, h: 400 };
      const camera = cameraReadableOf(all, frames[0] as (typeof frames)[0], VIEWPORT, 20, NO_CORNER, frames);
      expect(camera).toEqual(cameraClearOf(all, VIEWPORT, 20, NO_CORNER, frames));
      expect(camera.k).toBeGreaterThanOrEqual(READABLE_ZOOM);
    });

    it('stays at the floor, centred on the focus, when fitting them all would go below it', () => {
      const focus = { x: 3000, y: 200, w: 900, h: 400 };
      const all = { x: 0, y: 0, w: 8000, h: 800 };
      const camera = cameraReadableOf(all, focus, VIEWPORT, 20, NO_CORNER, [focus]);
      expect(camera.k).toBe(READABLE_ZOOM);
      const shown = screenRectOf(focus, camera);
      expect(shown.x + shown.w / 2).toBeCloseTo(VIEWPORT.w / 2);
      expect(shown.y + shown.h / 2).toBeCloseTo(VIEWPORT.h / 2);
    });

    it('keeps the top-left corner of a focus larger than the viewport at the floor in view', () => {
      const focus = { x: 500, y: 500, w: 9000, h: 6000 };
      const camera = cameraReadableOf({ x: 0, y: 0, w: 20000, h: 9000 }, focus, VIEWPORT, 20, NO_CORNER, [
        focus,
      ]);
      const shown = screenRectOf(focus, camera);
      expect(shown.x).toBeCloseTo(20);
      expect(shown.y).toBeCloseTo(20);
    });

    it('drops to the floor when only a corner-clear view would go below it', () => {
      const frames = [
        { x: 0, y: 0, w: 900, h: 300 },
        { x: 1000, y: 0, w: 900, h: 300 },
        { x: 0, y: 400, w: 900, h: 300 },
        { x: 1000, y: 400, w: 900, h: 300 },
        { x: 2000, y: 400, w: 900, h: 300 },
      ];
      const all = { x: 0, y: 0, w: 1900, h: 300 };
      const corner = { w: 240, h: 160 };
      const floor = cameraClearOf(all, VIEWPORT, 20, corner, frames).k + 0.01;
      const camera = cameraReadableOf(
        all,
        frames[0] as (typeof frames)[0],
        VIEWPORT,
        20,
        corner,
        frames,
        floor,
      );
      expect(camera.k).toBe(floor);
    });

    it('#1527: keeps every waiting frame in view at the floor when the corner dodge alone pushed it below it', () => {
      // Both waiting frames fit the viewport well above the floor on their own (`whole`); only the corner-avoidance
      // step, which only ever steps the zoom further down than that plain fit, lands below it here. Centring only on
      // `focus` at the floor (the pre-#1527 behaviour) then cut the second frame at the canvas edge.
      const row = [
        { x: 0, y: 0, w: 900, h: 300 },
        { x: 1000, y: 0, w: 900, h: 300 },
      ];
      // Dense bands above and below the row so that centring, a top pin or a bottom pin each still leaves some
      // band inside the corner at the plain fit's zoom, forcing the corner dodge to shrink further to clear it.
      const bandAbove = [-1, 0, 1, 2].map((column) => ({ x: column * 1000, y: -1200, w: 900, h: 1100 }));
      const bandBelow = [-1, 0, 1, 2].map((column) => ({ x: column * 1000, y: 400, w: 900, h: 1100 }));
      const all = { x: 0, y: 0, w: 1900, h: 300 };
      const corner = { w: 240, h: 160 };
      const frames = [...row, ...bandAbove, ...bandBelow];
      const whole = cameraFor(all, VIEWPORT, 20);
      const clear = cameraClearOf(all, VIEWPORT, 20, corner, frames);
      expect(clear.k).toBeLessThan(whole.k);
      const floor = (clear.k + whole.k) / 2;
      const camera = cameraReadableOf(all, row[0] as (typeof row)[0], VIEWPORT, 20, corner, frames, floor);
      expect(camera.k).toBe(floor);
      for (const frame of row) {
        const shown = screenRectOf(frame, camera);
        expect(shown.x, 'left edge').toBeGreaterThanOrEqual(-0.5);
        expect(shown.x + shown.w, 'right edge').toBeLessThanOrEqual(VIEWPORT.w + 0.5);
        expect(shown.y, 'top edge').toBeGreaterThanOrEqual(-0.5);
        expect(shown.y + shown.h, 'bottom edge').toBeLessThanOrEqual(VIEWPORT.h + 0.5);
      }
    });

    it('is the zoom where a frame title reaches the kit’s smallest text, inside «Обзор»', () => {
      expect(READABLE_ZOOM).toBeCloseTo(SMALLEST_TEXT_PX / FRAME_TITLE_PX);
      expect(READABLE_ZOOM).toBeGreaterThanOrEqual(MAP_BELOW);
      expect(lodOf(READABLE_ZOOM)).toBe('overview');
    });

    it('reads the title size and the smallest text from the styles it mirrors', () => {
      const here = dirname(fileURLToPath(import.meta.url));
      const frameCss = readFileSync(join(here, 'canvas-frame.css'), 'utf8');
      const tokens = readFileSync(join(here, '../../../../shared/ui/src/tokens/tokens.css'), 'utf8');
      const px = (name: string): number => Number(new RegExp(`--${name}:\\s*(\\d+)px`).exec(tokens)?.[1]);
      const title = /\.cf__title \{[^}]*font-size: calc\(var\(--fs-md\) \* (\d+)\)/.exec(frameCss);
      expect(Number(title?.[1]) * px('fs-md')).toBe(FRAME_TITLE_PX);
      expect(px('fs-2xs')).toBe(SMALLEST_TEXT_PX);
    });
  });
  describe('cameraOpeningOf (#1523)', () => {
    const NO_CORNER = { w: 0, h: 0 };

    it('opens on the whole board when its titles read there', () => {
      const frames = [
        { x: 0, y: 0, w: 900, h: 400 },
        { x: 1000, y: 0, w: 900, h: 400 },
      ];
      const board = { x: 0, y: 0, w: 1900, h: 400 };
      const first = frames[0] as (typeof frames)[0];
      const camera = cameraOpeningOf(board, 48, first, first, VIEWPORT, 56, NO_CORNER, frames);
      expect(camera).toEqual(cameraClearOf(board, VIEWPORT, 48, NO_CORNER, frames));
      expect(lodOf(camera.k)).not.toBe('map');
    });

    it('opens on the waiting frames, never «Карта», when the whole board would fall below the readable zoom', () => {
      const waiting = [
        { x: 0, y: 0, w: 900, h: 300 },
        { x: 1000, y: 0, w: 900, h: 300 },
      ];
      const frames = [
        ...waiting,
        ...[2, 3, 4, 5, 6, 7].map((column) => ({ x: column * 1000, y: 0, w: 900, h: 300 })),
      ];
      const board = { x: 0, y: 0, w: 7900, h: 300 };
      const all = { x: 0, y: 0, w: 1900, h: 300 };
      const first = waiting[0] as (typeof waiting)[0];
      expect(cameraClearOf(board, VIEWPORT, 48, NO_CORNER, frames).k).toBeLessThan(READABLE_ZOOM);
      const camera = cameraOpeningOf(board, 48, all, first, VIEWPORT, 56, NO_CORNER, frames);
      expect(camera).toEqual(cameraReadableOf(all, first, VIEWPORT, 56, NO_CORNER, frames));
      expect(camera.k).toBeGreaterThanOrEqual(READABLE_ZOOM);
      expect(lodOf(camera.k)).toBe('overview');
      // A frame title is at least the kit's smallest text on screen.
      expect(FRAME_TITLE_PX * camera.k).toBeGreaterThanOrEqual(SMALLEST_TEXT_PX - 1e-9);
      for (const frame of waiting) {
        const shown = screenRectOf(frame, camera);
        expect(shown.x).toBeGreaterThanOrEqual(0);
        expect(shown.x + shown.w).toBeLessThanOrEqual(VIEWPORT.w);
      }
    });

    it('stays at the readable floor, centred on the focus, when even the waiting frames do not fit above it', () => {
      const frames = [0, 1, 2, 3, 4, 5, 6, 7].map((column) => ({ x: column * 1000, y: 0, w: 900, h: 300 }));
      const board = { x: 0, y: 0, w: 7900, h: 300 };
      const focus = frames[3] as (typeof frames)[0];
      const camera = cameraOpeningOf(board, 48, board, focus, VIEWPORT, 56, NO_CORNER, frames);
      expect(camera.k).toBe(READABLE_ZOOM);
      const shown = screenRectOf(focus, camera);
      expect(shown.x + shown.w / 2).toBeCloseTo(VIEWPORT.w / 2);
    });
  });
});
