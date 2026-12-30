import { defineConfig, devices, type ReporterDescription } from '@playwright/test';
import { streamSuffix } from './src/stack/stack-ports';
import { accessHeadersFromEnv, accessRunOptions } from './src/support/access-headers';

/**
 * console-e2e (#14). Each worker starts its own local stack (fake GitHub + the api bundle on a fresh local D1, see
 * src/stack/local-stack.ts) unless `BASE_URL` names a running target — a Docker container or stage. For stage,
 * `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` (the Access service token, from the environment's secrets) are
 * sent to the target's origin only (`support/fixtures.ts`, never `extraHTTPHeaders`), and such a run keeps no trace
 * and no HTML report, which would record them (#142); specs that reset data or need the fake GitHub skip themselves
 * there.
 */
const isCI = process.env['CI'] !== undefined && process.env['CI'] !== '';
const access = accessRunOptions(accessHeadersFromEnv(process.env));
const htmlReport: ReporterDescription[] = access.htmlReport
  ? [['html', { open: 'never', outputFolder: '../../dist/.playwright/apps/console-e2e/report' }]]
  : [];

const iphone = devices['iPhone 13'];
// The demo device: a 390 px wide iPhone (the 2026-10-16 demo runs on one).
const iphoneViewport = { width: 390, height: 844 };

export default defineConfig({
  testDir: './src',
  testMatch: '**/*.e2e.ts',
  // A run with its own E2E_PORT_BASE keeps its own output, so runs side by side do not clear each other's (#982).
  outputDir: `../../dist/.playwright/apps/console-e2e/test-output${streamSuffix()}`,
  globalSetup: './src/stack/global-setup.ts',
  // #1454: `false` sharded by file, so the heavy tail files always landed in the same contiguous block and one shard
  // carried most of the load. `true` has `--shard` distribute individual tests instead, which still splits by test
  // count, not duration — the slowest shard was still over budget after this change (#1454), rebalanced by ci.yml's
  // PWTEST_SHARD_WEIGHTS in #1488; the small projects below are unsharded and unaffected either way. Every file that
  // needs its tests to run in order and on one worker (a later test reads an earlier one's write, with no reset
  // between them) says so with `test.describe.configure({ mode: 'serial' })` — grep the suite for it before adding a
  // test that depends on another.
  fullyParallel: true,
  forbidOnly: isCI,
  // No retries: a flaky step is a bug to fix, and a retried answer would hit the 60 s replay window anyway.
  retries: 0,
  // Two stacks of three Miniflare servers each plus the browsers fit a CI runner and a laptop alike.
  workers: 2,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: isCI ? [['github'], ['list'], ...htmlReport] : [['list']],
  use: {
    locale: 'ru-RU',
    timezoneId: 'Europe/Kyiv',
    // The service worker would answer some requests itself, out of reach of page.route() and the request guard.
    serviceWorkers: 'block',
    trace: access.trace,
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'iphone',
      use: {
        browserName: 'chromium',
        viewport: iphoneViewport,
        deviceScaleFactor: iphone.deviceScaleFactor,
        isMobile: true,
        hasTouch: true,
        userAgent: iphone.userAgent,
      },
    },
    {
      name: 'desktop',
      use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } },
    },
    {
      // Safari's engine on the demo path, the flow the owner runs on the phone, and on the design renderer's
      // isolation (#780 S3: the sandbox, the hashed script and frame-ancestors are judged by each engine), on the
      // empty chat's composer fill (#1532: focus and caret after a script-set value), and on the chunk error
      // state's address bar (#1525, #1529: QA had run it there only locally), and on a video's key frames (#1555: each
      // engine decodes and seeks its own way).
      name: 'iphone-webkit',
      testMatch: [
        '**/demo-path.e2e.ts',
        '**/design-renderer.e2e.ts',
        '**/chat-empty-state.e2e.ts',
        '**/chunk-error-url.e2e.ts',
        '**/attachment-video.e2e.ts',
      ],
      use: { ...iphone, viewport: iphoneViewport },
    },
    {
      // Firefox holds the arrow keys of a segmented control that is `off` (#1293, #1300): one test, not the suite.
      name: 'desktop-firefox',
      testMatch: '**/team-config.e2e.ts',
      grep: /choosing the subscription needs its warning ticked/,
      use: { browserName: 'firefox', viewport: { width: 1440, height: 900 } },
    },
  ],
});
