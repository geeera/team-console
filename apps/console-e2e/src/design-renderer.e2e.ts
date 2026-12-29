import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Frame, Page, Request } from '@playwright/test';
import { WORKSPACE_ROOT } from './stack/workspace';
import { expect, test } from './support/fixtures';

/**
 * The design renderer (#780 S3): the console frames `/design-renderer/` in `<iframe sandbox="allow-scripts">` at a
 * device size and talks to it by `postMessage` only. The frame draws the fixture with the real kit at phone and Mac
 * size (the kit's phone media queries see a phone), in dark and light, answers with node boxes, and in edit mode
 * sends the selected node. Isolation: its origin is opaque, it has no cookies and no storage, it cannot read the console, and it cannot
 * reach the API — not from the frame, and not when the page is opened by itself. The page loads nothing after its
 * document (script, styles and fonts are inline), so Access in front of a deployed console never meets it.
 *
 * The console has no screen that hosts it yet (#780 S5); the spec mounts the frame on the shell the way
 * `DesignRendererFrame` does (same attributes, same messages), which its unit spec covers.
 */
const DOC: unknown = JSON.parse(
  readFileSync(join(WORKSPACE_ROOT, 'apps/design-renderer/src/app/testing/fixture-doc.json'), 'utf8'),
);
const PHONE_MEDIA = '(max-width: 519.98px)';

interface Received {
  readonly origin: string;
  readonly data: {
    readonly kind: string;
    readonly seq?: number;
    readonly id?: string;
    readonly boxes?: Box[];
  };
}
interface Box {
  readonly id: string;
  readonly w: number;
  readonly h: number;
}

declare global {
  interface Window {
    rendererMessages?: Received[];
  }
}

async function mountRenderer(page: Page, size: { w: number; h: number }): Promise<Frame> {
  await page.goto('/settings');
  await page.evaluate(({ w, h }) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('allow', '');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('data-testid', 'renderer-under-test');
    iframe.style.cssText = `width:${w}px;height:${h}px;border:0;position:fixed;top:0;left:0;z-index:9999`;
    window.rendererMessages = [];
    window.addEventListener('message', (event) => {
      if (event.source === iframe.contentWindow) {
        window.rendererMessages?.push({ origin: event.origin, data: event.data as Received['data'] });
      }
    });
    iframe.src = '/design-renderer/';
    document.body.append(iframe);
  }, size);
  await waitForMessage(page, 'tc-design:ready');
  const frame = page.frames().find((candidate) => new URL(candidate.url()).pathname === '/design-renderer/');
  if (frame === undefined) throw new Error('the renderer frame did not load');
  return frame;
}

async function waitForMessage(page: Page, kind: string, seq?: number): Promise<Received> {
  const handle = await page.waitForFunction(
    ({ kind, seq }) =>
      window.rendererMessages?.find(
        (m) => m.data.kind === kind && (seq === undefined || m.data.seq === seq),
      ) ?? null,
    { kind, seq },
  );
  return (await handle.jsonValue()) as Received;
}

async function sendRender(page: Page, render: Record<string, unknown>): Promise<void> {
  await page.evaluate((message) => {
    document
      .querySelector<HTMLIFrameElement>('[data-testid="renderer-under-test"]')
      ?.contentWindow?.postMessage(message, '*');
  }, render);
}

const render = (seq: number, frameId: string, mode = 'view', theme = 'dark') => ({
  kind: 'tc-design:render',
  v: 1,
  seq,
  doc: DOC,
  frameId,
  theme,
  motion: 'reduce',
  lang: 'ru',
  mode,
});

for (const device of [
  { name: 'phone', frameId: 'f-phone', w: 375, h: 812, isPhone: true, title: 'n-title' },
  { name: 'Mac', frameId: 'f-mac', w: 1440, h: 900, isPhone: false, title: 'n-title-mac' },
]) {
  test(`draws the fixture frame with the kit at ${device.name} size, in its own theme`, async ({
    page,
  }, testInfo) => {
    const frame = await mountRenderer(page, device);

    await sendRender(page, render(1, device.frameId));
    const rendered = await waitForMessage(page, 'tc-design:rendered', 1);

    expect(rendered.origin).toBe('null');
    const title = rendered.data.boxes?.find((box) => box.id === device.title);
    expect(title?.h).toBeGreaterThan(0);
    expect(title?.w).toBeLessThanOrEqual(device.w);
    expect(await frame.evaluate(() => window.innerWidth)).toBe(device.w);
    expect(await frame.evaluate((media) => window.matchMedia(media).matches, PHONE_MEDIA)).toBe(
      device.isPhone,
    );
    expect(await frame.evaluate(() => document.documentElement.dataset['theme'])).toBe('dark');
    await expect(frame.locator(`[data-text-node="${device.title}"]`)).toHaveText('Команда');
    const suffix = device.title.slice('n-title'.length);
    await expect(frame.locator(`[data-node="n-button${suffix}"] [tc-button]`)).toHaveText('Открыть');
    await expect(frame.locator(`[data-node="n-chip${suffix}"] tc-chip`)).toContainText('Идёт');
    // The app's theme does not leak in: the frame is dark whatever the console shows.
    expect(await page.evaluate(() => document.documentElement.dataset['theme'] ?? 'system')).not.toBe('dark');
    const darkBackground = await frame.evaluate(
      () => getComputedStyle(document.querySelector('tc-renderer-root') as Element).backgroundColor,
    );

    // Light, by a theme switch alone: the kit's tokens follow the frame's own `data-theme`.
    await page.evaluate(() => {
      document
        .querySelector<HTMLIFrameElement>('[data-testid="renderer-under-test"]')
        ?.contentWindow?.postMessage({ kind: 'tc-design:theme', v: 1, theme: 'light' }, '*');
    });
    await expect.poll(() => frame.evaluate(() => document.documentElement.dataset['theme'])).toBe('light');
    const lightBackground = await frame.evaluate(
      () => getComputedStyle(document.querySelector('tc-renderer-root') as Element).backgroundColor,
    );
    expect(lightBackground).not.toBe(darkBackground);

    const shot = testInfo.outputPath(`renderer-${device.name}.png`);
    await page.locator('[data-testid="renderer-under-test"]').screenshot({ path: shot });
    await testInfo.attach(`renderer-${device.name}`, { path: shot, contentType: 'image/png' });
  });
}

test('sends the selected node in edit mode, and nothing in view mode', async ({ page }) => {
  const frame = await mountRenderer(page, { w: 375, h: 812 });
  await sendRender(page, render(1, 'f-phone', 'view'));
  await waitForMessage(page, 'tc-design:rendered', 1);
  await frame.locator('[data-node="n-chip"]').click();
  expect(
    await page.evaluate(() => window.rendererMessages?.some((m) => m.data.kind === 'tc-design:select')),
  ).toBe(false);

  await sendRender(page, render(2, 'f-phone', 'edit'));
  await waitForMessage(page, 'tc-design:rendered', 2);
  await frame.locator('[data-node="n-chip"]').click();

  expect((await waitForMessage(page, 'tc-design:select')).data.id).toBe('n-chip');
});

test.describe('isolation', () => {
  // WebKit reports the refused top navigation the probe below makes as a page error; that refusal is what it proves.
  test.use({ allowedPageErrors: [/frame attempting navigation of the top-level window is sandboxed/] });

  test('the frame is isolated: opaque origin, no cookies, no storage, no console, no API', async ({
    page,
  }) => {
    const fromFrame: Request[] = [];
    page.on('request', (request) => {
      // The shell itself calls /api; anything a child frame asks for is the renderer's (its navigation included).
      if (request.frame() !== page.mainFrame()) fromFrame.push(request);
    });
    const frame = await mountRenderer(page, { w: 375, h: 812 });
    await sendRender(page, render(1, 'f-phone'));
    await waitForMessage(page, 'tc-design:rendered', 1);

    const probe = await frame.evaluate(async () => {
      const attempt = async (run: () => unknown): Promise<string> => {
        try {
          await run();
          return 'allowed';
        } catch (error) {
          return error instanceof Error ? error.name : 'refused';
        }
      };
      return {
        origin: self.origin,
        cookie: await attempt(() => document.cookie),
        storage: await attempt(() => localStorage.getItem('tc.person.state.v1')),
        parentDocument: await attempt(() => window.parent.document.title),
        api: await attempt(() => fetch('/api/v1/projects', { credentials: 'include' })),
        apiAbsolute: await attempt(() => fetch(`${location.origin}/api/v1/projects`)),
        topNavigation: await attempt(() => {
          // Same origin on purpose: were it allowed, the test would see the console move, not a request leave.
          (window.top as Window).location.href = `${location.origin}/needs-you`;
        }),
        // Queued or not, a beacon never leaves under `connect-src 'none'`: the request list below proves it.
        beacon: await attempt(() => navigator.sendBeacon(`${location.origin}/api/v1/projects`, '{}')),
      };
    });

    expect(probe.origin).toBe('null');
    expect(probe.cookie).toBe('SecurityError');
    expect(probe.storage).toBe('SecurityError');
    expect(probe.parentDocument).toBe('SecurityError');
    expect(probe.api).not.toBe('allowed');
    expect(probe.apiAbsolute).not.toBe('allowed');
    expect(new URL(page.url()).pathname).toBe('/settings');
    // Its document is the only thing the frame ever fetched: script, styles and fonts are inline, nothing reached /api.
    expect(fromFrame.map((request) => new URL(request.url()).pathname)).toEqual(['/design-renderer/']);
  });
});

test('opened by itself, the page is still sandboxed and cannot use the session', async ({ page }) => {
  const response = await page.goto('/design-renderer/');

  expect(response?.headers()['content-security-policy']).toContain('sandbox allow-scripts');
  expect(response?.headers()['content-security-policy']).toContain("connect-src 'none'");
  expect(await page.evaluate(() => self.origin)).toBe('null');
  const api = await page.evaluate(async () => {
    try {
      await fetch('/api/v1/projects');
      return 'allowed';
    } catch {
      return 'refused';
    }
  });
  expect(api).toBe('refused');
  // Opened on its own it waits for a console that is not there: nothing is drawn.
  await expect(page.locator('[data-node]')).toHaveCount(0);
});
