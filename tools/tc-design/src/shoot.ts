import { createHash } from 'node:crypto';
import {
  DESIGN_FILE_LIMIT,
  DESIGN_PROTOCOL_VERSION,
  DESIGN_THEMES,
  designFrameSize,
  designRendererPolicyOf,
  type DesignDocument,
  type DesignFrame,
  type DesignLang,
  type DesignSize,
  type DesignTheme,
  DESIGN_RENDERER_PATH,
} from '@shared/contracts';

/** One screenshot of one frame in one theme: the fallback the board and the #277 viewer show (addendum §1, D6). */
export interface Shot {
  readonly file: string;
  readonly frameId: string;
  readonly theme: DesignTheme;
  readonly size: DesignSize;
  /** `screens.json`'s entry for the file (G1, G2), as `screenEntriesOf` in the console reads it. */
  readonly entry: ScreenJsonEntry;
}

export interface ScreenJsonEntry {
  readonly file: string;
  readonly title: string;
  /** Only a named device: a custom frame size has no device key, and its file name no `mac-`/`phone-` prefix. */
  readonly device?: 'mac' | 'phone';
  readonly theme: DesignTheme;
  readonly state: string;
  readonly variant?: string;
  /** The owner's pick of a directions round: every screen of the picked variant. */
  readonly picked?: true;
}

/** The files `shoot` owns in a round folder: anything else there (the designer's own files) is never touched. */
export const SHOT_FILE = /^(?:mac|phone|custom)-\d{2}-[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}-(?:light|dark)\.png$/;

/** `design.json`, `screens.json` and the shots must fit the console's per-issue listing (`DESIGN_FILE_LIMIT`). */
export const SHOTS_MAX = DESIGN_FILE_LIMIT - 2;

function deviceWordOf(frame: DesignFrame): 'mac' | 'phone' | 'custom' {
  return typeof frame.device === 'string' ? frame.device : 'custom';
}

/** Every frame in document order, in each of its themes (absent means both, as the contract says). */
export function shotsOf(doc: DesignDocument): Shot[] {
  return doc.frames.flatMap((frame, index) => {
    const device = deviceWordOf(frame);
    const number = String(index + 1).padStart(2, '0');
    // The id is the file name's middle: the check keeps ids to [A-Za-z0-9_.:-], and ':' is not a file name everywhere.
    const stem = `${device}-${number}-${frame.id.replaceAll(':', '_')}`;
    return (frame.themes ?? DESIGN_THEMES).map((theme): Shot => {
      const file = `${stem}-${theme}.png`;
      const picked = doc.picked !== undefined && frame.variant === doc.picked;
      return {
        file,
        frameId: frame.id,
        theme,
        size: designFrameSize(frame.device),
        entry: {
          file,
          title: frame.name,
          ...(device === 'custom' ? {} : { device }),
          theme,
          state: frame.state,
          ...(frame.variant === undefined ? {} : { variant: frame.variant }),
          ...(picked ? { picked: true as const } : {}),
        },
      };
    });
  });
}

/** `screens.json` beside the shots: two-space JSON, one entry per shot in board order. */
export function screensJsonOf(shots: readonly Shot[]): string {
  return `${JSON.stringify(
    shots.map((shot) => shot.entry),
    null,
    2,
  )}\n`;
}

/** The shots an earlier `shoot` left that this one no longer makes (a frame deleted, a theme dropped). */
export function staleShotsOf(existing: readonly string[], shots: readonly Shot[]): string[] {
  const kept = new Set(shots.map((shot) => shot.file));
  return existing.filter((file) => SHOT_FILE.test(file) && !kept.has(file)).sort();
}

/** What draws one frame; the real one is Playwright driving the renderer page (`playwrightRenderer`). */
export interface FrameRenderer {
  render(doc: DesignDocument, shot: Shot): Promise<Uint8Array>;
  close(): Promise<void>;
}

// ───────────── the renderer page under Playwright ─────────────

/** A name that resolves nowhere (RFC 2606): every request of the page is answered or refused by the route below. */
export const SHOOT_ORIGIN = 'http://tc-design.invalid';
const RENDER_TIMEOUT_MS = 30_000;

/** The CSP source of an inline script: `'sha256-<base64>'` of its exact text (as the renderer build names it). */
export function scriptHashOf(code: string): string {
  return `'sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}'`;
}

const INLINE_SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;

/**
 * The renderer page's policy, as the api Worker serves it (#1266): the page is self-contained with exactly one inline
 * script, named by its hash. A page with another shape is refused rather than run under a looser policy.
 */
export function rendererPolicyOfPage(html: string): string {
  const scripts = [...html.matchAll(INLINE_SCRIPT)];
  if (scripts.length !== 1 || /<script\b[^>]*\bsrc=/i.test(html)) {
    throw new Error('the renderer page must carry exactly one inline script and no script file');
  }
  return designRendererPolicyOf(scriptHashOf(scripts[0]?.[1] ?? ''));
}

/** The host page's policy: its own inline script, the renderer frame of the shoot origin, and no network at all. */
export function hostPolicyOf(hostHtml: string): string {
  const script = [...hostHtml.matchAll(INLINE_SCRIPT)][0]?.[1] ?? '';
  return [
    "default-src 'none'",
    `script-src ${scriptHashOf(script)}`,
    "style-src 'unsafe-inline'",
    `frame-src ${SHOOT_ORIGIN}${DESIGN_RENDERER_PATH}`,
    "connect-src 'none'",
    "img-src 'none'",
    "font-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * CSP has no directive Chromium enforces for WebRTC, so the peer-connection APIs are removed from every frame before
 * any page script runs, and the browser is launched with non-proxied UDP off (`SHOOT_LAUNCH_ARGS`).
 */
export const NO_WEBRTC_SCRIPT = `for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate', 'WebTransport']) { try { delete globalThis[name]; } catch {} }`;
export const SHOOT_LAUNCH_ARGS = [
  '--force-webrtc-ip-handling-policy',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  // A proxy that answers nothing: the routes fulfil or abort every request first, so only traffic that slips past
  // them (a WebRTC relay over TCP) would ever reach it, and it goes nowhere.
  '--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=<-loopback>',
] as const;

/**
 * The host page: one sandboxed frame of the renderer at the shot's size, exactly as the console frames it (no
 * `allow-same-origin`), and a listener that keeps the renderer's answers. Only the frame's own messages count.
 */
export function hostPageOf(size: DesignSize): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}iframe{border:0;display:block}</style></head><body><iframe id="renderer" title="design" sandbox="allow-scripts" referrerpolicy="no-referrer" width="${String(size.w)}" height="${String(size.h)}" src="/design-renderer/"></iframe><script>
window.__tc = { ready: false, answers: {} };
const frame = document.getElementById('renderer');
window.addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow || typeof event.data !== 'object' || event.data === null) return;
  if (event.data.kind === 'tc-design:ready') window.__tc.ready = true;
  if (event.data.kind === 'tc-design:rendered' || event.data.kind === 'tc-design:failed') window.__tc.answers[event.data.seq] = event.data;
});
window.__tcRender = (message) => frame.contentWindow.postMessage(message, '*');
</script></body></html>`;
}

/** The parts of Playwright `shoot` uses, typed here so the bundle does not carry Playwright's types or code. */
interface PwRoute {
  request(): { url(): string };
  fulfill(response: {
    status: number;
    contentType: string;
    body: string;
    headers: Record<string, string>;
  }): Promise<void>;
  abort(): Promise<void>;
}
interface PwWebSocketRoute {
  close(options?: { code?: number; reason?: string }): Promise<void>;
}
interface PwFrame {
  parentFrame(): PwFrame | null;
  evaluate(fn: string): Promise<unknown>;
}
interface PwPage {
  goto(url: string): Promise<unknown>;
  evaluate(fn: string): Promise<unknown>;
  mainFrame(): PwFrame;
  frames(): PwFrame[];
  screenshot(options: { type: 'png' }): Promise<Uint8Array>;
  close(): Promise<void>;
}
interface PwContext {
  route(url: string, handler: (route: PwRoute) => Promise<void>): Promise<void>;
  routeWebSocket(url: RegExp, handler: (ws: PwWebSocketRoute) => Promise<void>): Promise<void>;
  addInitScript(script: { content: string }): Promise<void>;
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
interface PwBrowser {
  newContext(options: {
    viewport: { width: number; height: number };
    deviceScaleFactor: number;
    reducedMotion: 'reduce';
    javaScriptEnabled: boolean;
  }): Promise<PwContext>;
  close(): Promise<void>;
}
export interface PwChromium {
  launch(options: { headless: boolean; args: readonly string[] }): Promise<PwBrowser>;
}

const POLL_MS = 25;

/**
 * Polls an expression with `page.evaluate` (the DevTools protocol, outside the page's CSP) until it is true:
 * `waitForFunction` evaluates a string predicate in the page, which the host's `script-src` rightly refuses.
 */
async function waitUntil(page: PwPage, expression: string, what: string): Promise<void> {
  const deadline = Date.now() + RENDER_TIMEOUT_MS;
  while ((await page.evaluate(expression)) !== true) {
    if (Date.now() > deadline)
      throw new Error(`timed out after ${String(RENDER_TIMEOUT_MS)} ms waiting for ${what}`);
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

function securityHeadersOf(policy: string): Record<string, string> {
  return { 'content-security-policy': policy, 'referrer-policy': 'no-referrer' };
}

/**
 * Waits until the renderer frame's fonts have loaded (`document.fonts.ready`) and two animation frames have painted.
 * The frame's document is opaque to the host page, but Playwright evaluates inside the frame itself.
 */
async function fontsReady(page: PwPage): Promise<void> {
  const main = page.mainFrame();
  const frame = page.frames().find((candidate) => candidate.parentFrame() === main);
  if (frame === undefined) throw new Error('the renderer frame is gone');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      fail(new Error(`timed out after ${String(RENDER_TIMEOUT_MS)} ms waiting for the renderer's fonts`));
    }, RENDER_TIMEOUT_MS);
  });
  try {
    await Promise.race([
      frame.evaluate(
        'document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(document.fonts.status)))))',
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

interface RenderAnswer {
  readonly kind: string;
  readonly reason?: string;
  readonly detail?: string;
  readonly value?: string;
}

/**
 * Draws each shot through the S3 renderer page (`renderer.html`, the same page the api Worker serves at
 * `/design-renderer/`) in headless Chromium at 2×. The page and its host are served from `SHOOT_ORIGIN` by a route,
 * and every other request is refused: the renderer reaches nothing, as in the console.
 */
export async function playwrightRenderer(
  chromium: PwChromium,
  rendererHtml: string,
  lang: DesignLang,
): Promise<FrameRenderer> {
  const rendererPolicy = rendererPolicyOfPage(rendererHtml);
  const browser = await chromium.launch({ headless: true, args: SHOOT_LAUNCH_ARGS });
  let seq = 0;
  return {
    async render(doc, shot) {
      const { w, h } = shot.size;
      const context = await browser.newContext({
        viewport: { width: w, height: h },
        deviceScaleFactor: 2,
        reducedMotion: 'reduce',
        javaScriptEnabled: true,
      });
      try {
        const hostHtml = hostPageOf(shot.size);
        const hostPolicy = hostPolicyOf(hostHtml);
        // On the context, so every page and frame of it is covered; WebSockets are never let out, CSP aside.
        await context.route('**/*', async (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== SHOOT_ORIGIN) return route.abort();
          if (url.pathname === '/') {
            return route.fulfill({
              status: 200,
              contentType: 'text/html',
              body: hostHtml,
              headers: securityHeadersOf(hostPolicy),
            });
          }
          if (url.pathname === DESIGN_RENDERER_PATH) {
            return route.fulfill({
              status: 200,
              contentType: 'text/html',
              body: rendererHtml,
              headers: securityHeadersOf(rendererPolicy),
            });
          }
          return route.abort();
        });
        await context.routeWebSocket(/.*/, async (ws) =>
          ws.close({ code: 1008, reason: 'no network while shooting' }),
        );
        await context.addInitScript({ content: NO_WEBRTC_SCRIPT });
        const page = await context.newPage();
        await page.goto(`${SHOOT_ORIGIN}/`);
        await waitUntil(page, 'window.__tc.ready === true', 'the renderer page to be ready');
        seq += 1;
        const message = {
          kind: 'tc-design:render',
          v: DESIGN_PROTOCOL_VERSION,
          seq,
          doc,
          frameId: shot.frameId,
          theme: shot.theme,
          motion: 'reduce',
          lang,
          mode: 'view',
        };
        await page.evaluate(`window.__tcRender(${JSON.stringify(message)})`);
        await waitUntil(page, `window.__tc.answers[${String(seq)}] !== undefined`, 'the renderer to answer');
        const answer = (await page.evaluate(`window.__tc.answers[${String(seq)}]`)) as RenderAnswer;
        if (answer.kind !== 'tc-design:rendered') {
          throw new Error(
            `the renderer could not draw ${shot.frameId} (${shot.theme}): ${answer.reason ?? 'failed'}` +
              `${answer.value ? ` “${answer.value}”` : ''}${answer.detail ? `: ${answer.detail}` : ''}`,
          );
        }
        await fontsReady(page);
        return await page.screenshot({ type: 'png' });
      } finally {
        await context.close();
      }
    },
    async close() {
      await browser.close();
    },
  };
}
