import {
  cameraFor,
  cameraShowing,
  clampZoom,
  liveWithin,
  lodOf,
  MAX_ZOOM,
  MIN_ZOOM,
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
});
