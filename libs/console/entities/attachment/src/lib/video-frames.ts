import { ATTACHMENT_FRAMES_MAX, ATTACHMENT_FRAME_MS_MAX } from '@shared/contracts';

/** One still picture of a video, and its place in it. */
export interface VideoFrame {
  readonly ms: number;
  readonly picture: Blob;
}

/** The long side of a frame: an agent's model sees no more than this (ADR 0016 decision 8). */
export const FRAME_LONG_SIDE_PX = 1568;
/** A video shorter than six seconds gives fewer frames: closer together they would show the same thing. */
const FRAMES_PER_SECOND_MAX = 2;
const FRAME_QUALITY = 0.8;
/** One step (opening the video, one jump) that takes longer than this will not end. */
const STEP_TIMEOUT_MS = 10_000;
/** A jump that shows no new picture (the video stands there already) says nothing, so the wait for one ends by itself. */
const PAINT_TIMEOUT_MS = 250;
/** How long one jump may still show nothing, how often that is looked at, and how many jumps one frame may take. */
const EMPTY_TIMEOUT_MS = 500;
const EMPTY_POLL_MS = 50;
const JUMPS_PER_FRAME = 2;
/** The second jump goes a little further: one to the very same place may be answered without a new picture. */
const JUMP_AGAIN_SECONDS = 0.01;
/** A channel up to this is black: decoders and colour conversion leave a little noise. */
const BLACK_MAX = 8;
/** The message waits for the frames, so a slow device sends the ones it has made by then. */
export const FRAMES_TIMEOUT_MS = 45_000;

/** Evenly spread, each in the middle of its share: the very first and last pictures of a recording are often empty. */
export function frameTimesOf(length: number): readonly number[] {
  if (!Number.isFinite(length) || length <= 0) {
    return [];
  }
  // The console stores no frame past the first day of a video.
  const seconds = Math.min(length, ATTACHMENT_FRAME_MS_MAX / 1000);
  const count = Math.min(ATTACHMENT_FRAMES_MAX, Math.max(1, Math.ceil(seconds * FRAMES_PER_SECOND_MAX)));
  return Array.from({ length: count }, (_, index) => ((index + 0.5) * seconds) / count);
}

/** The frame's size: the video's own, made smaller to fit, never larger. */
export function frameSizeOf(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } {
  const scale = Math.min(1, FRAME_LONG_SIDE_PX / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

class FramesStopped extends Error {}

/**
 * Still pictures of a video the owner has just chosen (#1555), made by this browser from the file on the device: nothing
 * is downloaded, and no code of ours parses the video. Answers what it could make: none when the browser cannot play the
 * file, fewer when it stops midway or takes too long. Never throws.
 */
export async function videoFramesOf(source: Blob, signal: AbortSignal): Promise<readonly VideoFrame[]> {
  const video = document.createElement('video');
  const address = URL.createObjectURL(source);
  const frames: VideoFrame[] = [];
  try {
    // Inside the `try`: Safari before 17.4 has no `any`, and the video then goes without frames.
    const stop = AbortSignal.any([signal, AbortSignal.timeout(FRAMES_TIMEOUT_MS)]);
    video.muted = true;
    // Without it an iPhone opens the video over the whole screen.
    video.playsInline = true;
    video.preload = 'auto';
    const opened = happened(video, 'loadeddata', stop);
    video.src = address;
    // iOS loads no picture and ends no jump before the video has started once; muted, it may start by itself. A refusal
    // needs no answer here: other browsers load the picture anyway, and iOS in low power mode ends in the timeout.
    video.play().catch(() => undefined);
    await opened;
    video.pause();
    const canvas = document.createElement('canvas');
    Object.assign(canvas, frameSizeOf(video.videoWidth, video.videoHeight));
    const context = canvas.getContext('2d');
    if (context === null || video.videoWidth === 0) {
      return [];
    }
    for (const at of frameTimesOf(await lengthOf(video, stop))) {
      if (!(await drawnAt(video, at, context, stop))) {
        continue;
      }
      const picture = await jpegOf(canvas);
      if (picture === null) {
        break;
      }
      frames.push({ ms: Math.round(at * 1000), picture });
    }
  } catch (error: unknown) {
    if (!(error instanceof FramesStopped)) {
      // A browser that plays a file and still refuses to draw it: the frames made so far are the answer.
      console.warn('video frames stopped', error instanceof Error ? error.name : 'unknown');
    }
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(address);
  }
  return signal.aborted ? [] : frames;
}

/**
 * Whether the canvas now holds the picture of that place. A browser may end a jump with no picture to draw, or a black
 * one, so it is asked again for a short while; a frame that stays empty tells the team nothing and is left out.
 */
async function drawnAt(
  video: HTMLVideoElement,
  seconds: number,
  context: CanvasRenderingContext2D,
  stop: AbortSignal,
): Promise<boolean> {
  const { width, height } = context.canvas;
  for (let again = 0; again < JUMPS_PER_FRAME; again += 1) {
    await jump(video, seconds + again * JUMP_AGAIN_SECONDS, stop);
    for (let waited = 0; waited <= EMPTY_TIMEOUT_MS; waited += EMPTY_POLL_MS) {
      if (stop.aborted) {
        throw new FramesStopped();
      }
      // A draw that does nothing would leave the picture of the place before.
      context.clearRect(0, 0, width, height);
      context.drawImage(video, 0, 0, width, height);
      if (!isEmptyPicture(context.getImageData(0, 0, width, height).data)) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, EMPTY_POLL_MS));
    }
  }
  return false;
}

/** Nothing was drawn, or black alone. */
export function isEmptyPicture(pixels: Uint8ClampedArray): boolean {
  for (let at = 0; at < pixels.length; at += 4) {
    const brightest = Math.max(pixels[at] ?? 0, pixels[at + 1] ?? 0, pixels[at + 2] ?? 0);
    if ((pixels[at + 3] ?? 0) > 0 && brightest > BLACK_MAX) {
      return false;
    }
  }
  return true;
}

/** A browser's own recording carries no length until its end was asked for. */
async function lengthOf(video: HTMLVideoElement, stop: AbortSignal): Promise<number> {
  if (Number.isFinite(video.duration)) {
    return video.duration;
  }
  await jump(video, Number.MAX_SAFE_INTEGER, stop);
  return Number.isFinite(video.duration) ? video.duration : video.currentTime;
}

async function jump(video: HTMLVideoElement, seconds: number, stop: AbortSignal): Promise<void> {
  const arrived = happened(video, 'seeked', stop);
  const painted = nextPicture(video);
  video.currentTime = seconds;
  await arrived;
  await painted;
}

/** WebKit may end a jump before it has the picture of that place, and the canvas would then draw a black one. */
function nextPicture(video: HTMLVideoElement): Promise<void> {
  if (!('requestVideoFrameCallback' in video)) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    video.requestVideoFrameCallback(() => resolve());
    video.addEventListener('seeked', () => setTimeout(resolve, PAINT_TIMEOUT_MS), { once: true });
  });
}

function happened(video: HTMLVideoElement, name: string, stop: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = new AbortController();
    const end = (settle: () => void) => (): void => {
      clearTimeout(timer);
      done.abort();
      settle();
    };
    const fail = end(() => reject(new FramesStopped()));
    const timer = setTimeout(fail, STEP_TIMEOUT_MS);
    video.addEventListener(name, end(resolve), { signal: done.signal });
    video.addEventListener('error', fail, { signal: done.signal });
    stop.addEventListener('abort', fail, { signal: done.signal });
    if (stop.aborted) {
      fail();
    }
  });
}

function jpegOf(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', FRAME_QUALITY));
}
