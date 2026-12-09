import { createHash } from 'node:crypto';
import { parseDesignDoc, type DesignDocument } from '@shared/contracts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NO_WEBRTC_SCRIPT,
  SHOOT_LAUNCH_ARGS,
  SHOOT_ORIGIN,
  hostPageOf,
  hostPolicyOf,
  playwrightRenderer,
  rendererPolicyOfPage,
  shotsOf,
  type PwChromium,
} from './shoot';

const FIXTURE = join(
  import.meta.dirname,
  '../../../libs/shared/contracts/fixtures/design/781-team-graph.design.json',
);
const parsed = parseDesignDoc(readFileSync(FIXTURE, 'utf8'));
if (!parsed.ok) throw new Error(parsed.reason.detail);
const doc: DesignDocument = parsed.doc;

const SCRIPT = 'console.log("renderer")';
const RENDERER = `<!doctype html><html><head><style>b{}</style></head><body><script type="module">${SCRIPT}</script></body></html>`;
const hashOf = (code: string): string => `'sha256-${createHash('sha256').update(code).digest('base64')}'`;

describe('the policies shoot renders under (#1266)', () => {
  it('gives the renderer page the console’s own policy, naming its one inline script by hash', () => {
    const policy = rendererPolicyOfPage(RENDERER);
    expect(policy).toContain(`script-src ${hashOf(SCRIPT)}`);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain('sandbox allow-scripts');
  });

  it.each([
    ['no script', '<!doctype html><body></body>'],
    ['two scripts', `<!doctype html><script>a</script><script>b</script>`],
    ['a script file', `<!doctype html><script src="x.js"></script>`],
  ])('refuses a renderer page with %s', (_name, html) => {
    expect(() => rendererPolicyOfPage(html)).toThrow('exactly one inline script');
  });

  it('lets the host page run only its own script, frame only the renderer and reach nothing', () => {
    const host = hostPageOf({ w: 375, h: 812 });
    const script = /<script>([\s\S]*?)<\/script>/.exec(host)?.[1] ?? '';
    const policy = hostPolicyOf(host);
    expect(policy).toContain(`script-src ${hashOf(script)}`);
    expect(policy).toContain(`frame-src ${SHOOT_ORIGIN}/design-renderer/`);
    expect(policy).toContain("connect-src 'none'");
    expect(policy).not.toContain("unsafe-inline'; script");
  });
});

describe('playwrightRenderer', () => {
  interface Fulfilled {
    readonly url: string;
    readonly headers?: Record<string, string>;
    readonly aborted: boolean;
  }

  function fakeChromium(): {
    chromium: PwChromium;
    launched: unknown[];
    fulfilled: Fulfilled[];
    initScripts: string[];
    sockets: string[];
    evaluatedInFrame: string[];
  } {
    const launched: unknown[] = [];
    const fulfilled: Fulfilled[] = [];
    const initScripts: string[] = [];
    const sockets: string[] = [];
    const evaluatedInFrame: string[] = [];
    let route: ((route: never) => Promise<void>) | undefined;
    let socket: ((ws: never) => Promise<void>) | undefined;
    const request = async (url: string): Promise<void> => {
      await route?.({
        request: () => ({ url: () => url }),
        fulfill: async (r: { headers: Record<string, string> }) => {
          fulfilled.push({ url, headers: r.headers, aborted: false });
        },
        abort: async () => {
          fulfilled.push({ url, aborted: true });
        },
      } as never);
    };
    const main = { parentFrame: () => null, evaluate: async () => undefined };
    const child = {
      parentFrame: () => main,
      evaluate: async (fn: string) => {
        evaluatedInFrame.push(fn);
        return 'loaded';
      },
    };
    const chromium: PwChromium = {
      launch: async (options) => {
        launched.push(options);
        return {
          newContext: async () => ({
            route: async (_url, handler) => {
              route = handler as never;
            },
            routeWebSocket: async (_url, handler) => {
              socket = handler as never;
            },
            addInitScript: async ({ content }) => {
              initScripts.push(content);
            },
            newPage: async () => ({
              goto: async (url: string) => {
                await request(url);
                await request(`${SHOOT_ORIGIN}/design-renderer/`);
                await request('https://evil.example/x.png');
                await request(`${SHOOT_ORIGIN}/other`);
                await socket?.({
                  close: async (o?: { reason?: string }) => {
                    sockets.push(o?.reason ?? 'closed');
                  },
                } as never);
              },
              evaluate: async (fn: string) =>
                fn.startsWith('window.__tc.answers[') && !fn.includes('!==')
                  ? { kind: 'tc-design:rendered' }
                  : fn.includes('ready === true') || fn.includes('!== undefined')
                    ? true
                    : undefined,
              mainFrame: () => main,
              frames: () => [main, child],
              screenshot: async () => new Uint8Array([1]),
              close: async () => undefined,
            }),
            close: async () => undefined,
          }),
          close: async () => undefined,
        };
      },
    };
    return { chromium, launched, fulfilled, initScripts, sockets, evaluatedInFrame };
  }

  it('serves both pages with their CSP, refuses everything else, closes WebSockets and removes WebRTC', async () => {
    const fake = fakeChromium();
    const renderer = await playwrightRenderer(fake.chromium, RENDERER, 'ru');
    const shot = shotsOf(doc)[0];
    if (shot === undefined) throw new Error('no shot');
    await renderer.render(doc, shot);
    await renderer.close();

    expect(fake.launched).toEqual([{ headless: true, args: SHOOT_LAUNCH_ARGS }]);
    const [host, page, outside, other] = fake.fulfilled;
    expect(host?.headers?.['content-security-policy']).toBe(hostPolicyOf(hostPageOf(shot.size)));
    expect(page?.headers?.['content-security-policy']).toBe(rendererPolicyOfPage(RENDERER));
    expect(outside).toEqual({ url: 'https://evil.example/x.png', aborted: true });
    expect(other?.aborted).toBe(true);
    expect(fake.sockets).toEqual(['no network while shooting']);
    expect(fake.initScripts).toEqual([NO_WEBRTC_SCRIPT]);
  });

  it('waits for the renderer frame’s fonts instead of a fixed delay', async () => {
    const fake = fakeChromium();
    const renderer = await playwrightRenderer(fake.chromium, RENDERER, 'ru');
    const shot = shotsOf(doc)[0];
    if (shot === undefined) throw new Error('no shot');
    await renderer.render(doc, shot);
    expect(fake.evaluatedInFrame).toHaveLength(1);
    expect(fake.evaluatedInFrame[0]).toContain('document.fonts.ready');
  });

  it('refuses a renderer page it cannot name by hash before launching a browser', async () => {
    const fake = fakeChromium();
    await expect(playwrightRenderer(fake.chromium, '<!doctype html>', 'ru')).rejects.toThrow('inline script');
    expect(fake.launched).toEqual([]);
  });
});
