import { test as base, expect, type Page } from '@playwright/test';
import { LocalStack, portsFor } from '../stack/local-stack';
import { accessHeadersFromEnv, routeAccessHeaders, scopeAccessHeaders } from './access-headers';
import { blockingViolations } from './axe';
import { resendingIdleResets } from './idle-reset';
import type { Stack } from './stack';

interface OutsideRequests {
  /** Lets the current test reach `origin` too (e.g. https://github.com, routed to the fake). */
  allow(origin: string): void;
}

interface WorkerFixtures {
  stack: Stack;
}

/**
 * The install card (#761) on a fresh device: `never` (the default) answers it before the app starts, so the card
 * neither holds the push nudge nor moves the layout in specs about something else; `fresh` leaves the device as a
 * first sign-in finds it.
 */
export type InstallPromptMemory = 'never' | 'fresh';
/**
 * The runner help's session memory (#1552): `answered` marks every state as already shown, so the help never opens by
 * itself over a spec about something else (its quiet entry still shows); `fresh` leaves the session empty.
 */
export type RunnerHelpMemory = 'answered' | 'fresh';

interface TestFixtures {
  installPrompt: InstallPromptMemory;
  installPromptMemory: void;
  runnerHelp: RunnerHelpMemory;
  runnerHelpMemory: void;
  accessHeaders: void;
  outsideRequests: OutsideRequests;
  /**
   * Page errors a spec provokes on purpose and expects, by exact pattern (a refusal it is proving). Empty for every
   * other spec, so an unexpected error still fails the test.
   */
  allowedPageErrors: readonly RegExp[];
  pageErrors: void;
  stackHealth: void;
  lateRoutes: void;
}

function externalStack(baseURL: string): Stack {
  return {
    baseURL: baseURL.replace(/\/+$/, ''),
    fakeURL: process.env['FAKE_GITHUB_URL'] ?? null,
    fakePushURL: null,
    isLocal: false,
    reset: () => Promise.reject(new Error('An external target (BASE_URL) cannot be reset')),
    incidents: () => [],
  };
}

/**
 * Playwright's own `serviceWorkers: 'block'` init script reads `navigator.serviceWorker` in every frame, which throws
 * in a sandboxed one without `allow-same-origin` (the design renderer, #780 S3; Chromium and WebKit word it apart). The app never reads it there (the
 * renderer bundle has no service worker code), so this one message is the harness's, not the page's.
 */
const PLAYWRIGHT_SANDBOXED_WORKER_BLOCK =
  /^(Failed to read the 'serviceWorker' property from 'Navigator': )?Service worker is disabled because the context is sandboxed and lacks the 'allow-same-origin' flag/i;

export const test = base.extend<TestFixtures, WorkerFixtures>({
  stack: [
    // Playwright reads a fixture's dependencies from this destructuring; the stack depends on none.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, workerInfo) => {
      const external = process.env['BASE_URL'];
      if (external !== undefined && external !== '') {
        await use(externalStack(external));
        return;
      }
      // Named by the worker process, not its slot: a worker restarted after a failure reuses the slot's ports but
      // must not wipe the logs of the stack that just failed.
      const local = await LocalStack.start(
        `worker-${workerInfo.workerIndex}`,
        portsFor(workerInfo.parallelIndex),
      );
      try {
        await use({
          baseURL: local.baseURL,
          fakeURL: local.fakeURL,
          fakePushURL: local.fakePushURL,
          isLocal: true,
          reset: (options) => local.reset(options),
          incidents: () => local.incidents(),
        });
      } finally {
        await local.stop();
      }
    },
    { scope: 'worker', timeout: 180_000 },
  ],

  installPrompt: ['never', { option: true }],

  runnerHelp: ['answered', { option: true }],

  runnerHelpMemory: [
    async ({ context, runnerHelp }, use) => {
      if (runnerHelp === 'answered') {
        await context.addInitScript(() => {
          // The app's own document only, as for the install prompt above.
          if (window === window.top && self.origin !== 'null') {
            sessionStorage.setItem(
              'tc.runner-help.v1',
              JSON.stringify({ shown: ['no-runner', 'outdated', 'offline', 'sign-in', 'no-projects'] }),
            );
          }
        });
      }
      await use();
    },
    { auto: true },
  ],

  allowedPageErrors: [[], { option: true }],

  installPromptMemory: [
    async ({ context, installPrompt }, use) => {
      if (installPrompt === 'never') {
        await context.addInitScript(() => {
          // The app's own document only: frames (design previews, sandboxed and opaque) and about:blank or data:
          // pages have no storage this origin may write, and reading it there throws. `self.origin`, not
          // `location.origin`: a sandboxed page opened by itself (the design renderer, #780) keeps its URL's origin
          // in `location` but has an opaque one of its own.
          if (window === window.top && self.origin !== 'null') {
            localStorage.setItem('tc.install-prompt.v1', JSON.stringify({ choice: 'never' }));
          }
        });
      }
      await use();
    },
    { auto: true },
  ],

  baseURL: async ({ stack }, use) => {
    await use(stack.baseURL);
  },

  // A target behind Cloudflare Access (#142): the service token goes to the target's origin only — the browser's
  // requests through a context route, the `request` fixture's per call. `page.request`/`context.request` carry no
  // token; specs that run on such a target use `request`.
  accessHeaders: [
    async ({ context, stack }, use) => {
      const access = accessHeadersFromEnv(process.env);
      if (access !== null) {
        await routeAccessHeaders(context, stack.baseURL, access);
      }
      await use();
    },
    { auto: true },
  ],

  // On the local stack the client resends a request workerd's 5 s idle close failed before the Worker read it (#957).
  request: async ({ request, stack }, use) => {
    const access = accessHeadersFromEnv(process.env);
    const scoped = access === null ? request : scopeAccessHeaders(request, stack.baseURL, access);
    await use(stack.isLocal ? resendingIdleResets(scoped) : scoped);
  },

  // Every test: the app talks to its own origin only (no CDN, font, analytics or GitHub request from the page).
  // #1589: it depends on `lateRoutes` only to be torn down before it. Chromium announces the target of a redirect the
  // page never follows, and Playwright holds that event while interception is on: switched off under this listener,
  // it would be reported as a request that left.
  outsideRequests: [
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the dependency is the teardown order
    async ({ context, stack, lateRoutes }, use) => {
      const allowed = new Set([new URL(stack.baseURL).origin]);
      const outside: string[] = [];
      context.on('request', (request) => {
        const url = new URL(request.url());
        if ((url.protocol === 'http:' || url.protocol === 'https:') && !allowed.has(url.origin)) {
          outside.push(`${request.method()} ${url.origin}${url.pathname}`);
        }
      });
      await use({ allow: (origin) => allowed.add(origin) });
      expect(outside, 'requests that left the app origin').toEqual([]);
    },
    { auto: true },
  ],

  // Every test: the stack kept serving throughout. A crash names itself here instead of surfacing as an empty screen.
  stackHealth: [
    async ({ stack }, use) => {
      const before = stack.incidents().length;
      await use();
      expect(
        stack.incidents().slice(before),
        'local stack servers that stopped serving during the test',
      ).toEqual([]);
    },
    { auto: true },
  ],

  // Every test: a route handler still reading when the context closes finds its response disposed (#1487). Nothing
  // reads a capture past the test's end, so drop the late calls.
  lateRoutes: [
    async ({ page }, use) => {
      await use();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    },
    { auto: true },
  ],

  pageErrors: [
    async ({ context, allowedPageErrors }, use) => {
      const errors: string[] = [];
      const expected = [PLAYWRIGHT_SANDBOXED_WORKER_BLOCK, ...allowedPageErrors];
      context.on('weberror', (error) => {
        const message = error.error().message;
        if (!expected.some((pattern) => pattern.test(message))) errors.push(message);
      });
      await use();
      expect(errors, 'uncaught errors in the page').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** Fails the test on any serious or critical axe violation, listing them. */
export async function expectAccessible(page: Page, screen: string): Promise<void> {
  const violations = await blockingViolations(page);
  expect(violations, `serious/critical axe violations on ${screen}`).toEqual([]);
}

/** Local stacks only: specs that reset data or count comments on the fake GitHub. */
export function requireLocalStack(stack: Stack): void {
  test.skip(!stack.isLocal, 'needs the local stack (fresh database and the fake GitHub)');
}
