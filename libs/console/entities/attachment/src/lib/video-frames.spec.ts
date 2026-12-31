import { FRAME_LONG_SIDE_PX, frameSizeOf, frameTimesOf, isEmptyPicture, videoFramesOf } from './video-frames';

/** The pictures themselves need a browser that plays video: `attachment-video.e2e.ts` makes them in Chromium and WebKit. */
describe('frameTimesOf', () => {
  it('spreads twelve frames evenly, each in the middle of its share', () => {
    const times = frameTimesOf(120);
    expect(times).toHaveLength(12);
    expect(times[0]).toBe(5);
    expect(times[11]).toBe(115);
  });

  it('takes fewer from a short video, and at least one', () => {
    expect(frameTimesOf(2)).toEqual([0.25, 0.75, 1.25, 1.75]);
    expect(frameTimesOf(0.1)).toEqual([0.05]);
  });

  it('stays inside the first day, past which the console stores no frame', () => {
    const times = frameTimesOf(200_000);
    expect(times).toHaveLength(12);
    expect(times.at(-1)).toBe(82_800);
  });

  it('takes none where the length says nothing', () => {
    expect(frameTimesOf(0)).toEqual([]);
    expect(frameTimesOf(Number.NaN)).toEqual([]);
    expect(frameTimesOf(Number.POSITIVE_INFINITY)).toEqual([]);
  });
});

describe('frameSizeOf', () => {
  it('fits the long side of either orientation and never enlarges', () => {
    expect(frameSizeOf(3840, 2160)).toEqual({ width: FRAME_LONG_SIDE_PX, height: 882 });
    expect(frameSizeOf(2160, 3840)).toEqual({ width: 882, height: FRAME_LONG_SIDE_PX });
    expect(frameSizeOf(640, 360)).toEqual({ width: 640, height: 360 });
  });
});

describe('isEmptyPicture', () => {
  it('is one where nothing was drawn, or black alone', () => {
    expect(isEmptyPicture(new Uint8ClampedArray(8))).toBe(true);
    expect(isEmptyPicture(new Uint8ClampedArray([0, 0, 0, 255, 8, 8, 8, 255]))).toBe(true);
  });

  it('is not one with anything to see in it, however small or dark', () => {
    expect(isEmptyPicture(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 20, 255]))).toBe(false);
  });
});

describe('videoFramesOf', () => {
  const revoke = vi.fn();

  beforeEach(() => {
    revoke.mockClear();
    vi.stubGlobal(
      'URL',
      Object.assign(class extends URL {}, { createObjectURL: () => 'blob:clip', revokeObjectURL: revoke }),
    );
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new Error('not allowed'));
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function madeVideo(): HTMLVideoElement {
    const video = document.createElement('video');
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((name: string) =>
      name === 'video' ? video : create(name),
    );
    return video;
  }

  it('starts the video muted and inline before it asks for a picture, without which iOS gives none', async () => {
    const video = madeVideo();
    const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
    const making = videoFramesOf(new Blob(['x']), new AbortController().signal);
    expect(play).toHaveBeenCalledTimes(1);
    expect([video.muted, video.playsInline]).toEqual([true, true]);
    video.dispatchEvent(new Event('error'));
    await making;
  });

  it('answers none for a file the browser cannot play, and lets go of the file', async () => {
    const video = madeVideo();
    const making = videoFramesOf(new Blob(['x']), new AbortController().signal);
    video.dispatchEvent(new Event('error'));
    expect(await making).toEqual([]);
    expect(revoke).toHaveBeenCalledWith('blob:clip');
    expect(video.hasAttribute('src')).toBe(false);
  });

  it('answers none in a Safari without AbortSignal.any', async () => {
    madeVideo();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('AbortSignal', { timeout: AbortSignal.timeout.bind(AbortSignal) });
    expect(await videoFramesOf(new Blob(['x']), new AbortController().signal)).toEqual([]);
    expect(revoke).toHaveBeenCalledWith('blob:clip');
  });

  /** A video of `duration` seconds that ends every jump at once; `drawn` says what each draw puts on the canvas. */
  function playing(
    duration: number,
    drawn: () => number,
  ): { readonly jumps: number[]; readonly draws: () => number } {
    const video = madeVideo();
    const jumps: number[] = [];
    Object.defineProperties(video, {
      duration: { value: duration },
      videoWidth: { value: 320 },
      videoHeight: { value: 180 },
      currentTime: {
        get: () => 0,
        set: (seconds: number) => {
          jumps.push(seconds);
          setTimeout(() => video.dispatchEvent(new Event('seeked')));
        },
      },
    });
    let level = 0;
    const drawImage = vi.fn(() => (level = drawn()));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      canvas: { width: 320, height: 180 },
      clearRect: () => (level = 0),
      drawImage,
      getImageData: () => ({ data: new Uint8ClampedArray([level, 0, 0, 255]) }),
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob(['jpeg'])));
    setTimeout(() => video.dispatchEvent(new Event('loadeddata')));
    return { jumps, draws: () => drawImage.mock.calls.length };
  }

  it('draws only after the picture of the new place is there', async () => {
    const { draws } = playing(0.1, () => 200);
    let paint: () => void = () => undefined;
    Object.assign(document.createElement('video'), {
      requestVideoFrameCallback: (callback: () => void) => {
        paint = callback;
        return 1;
      },
    });
    const making = videoFramesOf(new Blob(['x']), new AbortController().signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(draws()).toBe(0);
    paint();
    expect(await making).toMatchObject([{ ms: 50 }]);
    expect(draws()).toBe(1);
  });

  it('draws again while the browser has no picture yet, and takes the one that comes', async () => {
    let asked = 0;
    const { jumps } = playing(0.1, () => ((asked += 1) < 4 ? 0 : 200));
    expect(await videoFramesOf(new Blob(['x']), new AbortController().signal)).toMatchObject([{ ms: 50 }]);
    expect(asked).toBe(4);
    expect(jumps).toEqual([0.05]);
  });

  it('jumps once more for a frame that stays empty, then leaves it out and goes on', async () => {
    const { jumps } = playing(1, () => (jumps.length <= 2 ? 0 : 200));
    const frames = await videoFramesOf(new Blob(['x']), new AbortController().signal);
    expect(jumps).toEqual([0.25, 0.26, 0.75]);
    expect(frames).toMatchObject([{ ms: 750 }]);
  });

  it('answers none for a video that shows nothing', async () => {
    playing(0.1, () => 0);
    expect(await videoFramesOf(new Blob(['x']), new AbortController().signal)).toEqual([]);
  });

  it('stops at once when the file is removed', async () => {
    madeVideo();
    const stop = new AbortController();
    const making = videoFramesOf(new Blob(['x']), stop.signal);
    stop.abort();
    expect(await making).toEqual([]);
    expect(revoke).toHaveBeenCalledTimes(1);
  });
});
