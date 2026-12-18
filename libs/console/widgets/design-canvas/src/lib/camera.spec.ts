import {
  cameraClearOf,
  cameraFor,
  cameraShowing,
  clampZoom,
  liveWithin,
  lodOf,
  MAX_ZOOM,
  MIN_ZOOM,
  screenRectOf,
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
    // #1518: a 27 % whole-board fit is «Карта», not frames with 3–5 px chips.
    expect(lodOf(0.27)).toBe('map');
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
});
