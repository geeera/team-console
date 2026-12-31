import { TestBed } from '@angular/core/testing';
import { provideServiceWorker, SwRegistrationOptions } from '@angular/service-worker';
import { appIconDirOf, ENVIRONMENTS } from '@shared/contracts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appRoutes } from './app.routes';
import { serviceWorkerOptions } from './pwa';

const appRoot = join(import.meta.dirname, '..', '..');

function readJson(relativePath: string): unknown {
  return JSON.parse(readFileSync(join(appRoot, relativePath), 'utf8'));
}

interface NgswGroup {
  name: string;
  resources?: { files?: string[]; urls?: string[] };
  urls?: string[];
}

interface NgswConfig {
  index: string;
  assetGroups?: NgswGroup[];
  dataGroups?: NgswGroup[];
  navigationUrls?: string[];
}

// The manifest itself is built per environment by the api Worker (#237, apps/api/src/routes/app-identity.spec.ts);
// what the build must ship is every environment's icon set it points at.
describe('icon sets', () => {
  it.each(ENVIRONMENTS)('ships the %s icons the manifest and /brand/* serve', (environment) => {
    for (const file of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'favicon.ico']) {
      expect(() => readFileSync(join(appRoot, 'public', appIconDirOf(environment), file))).not.toThrow();
    }
  });

  it('has no static manifest or root favicon that would shadow what the Worker answers', () => {
    expect(existsSync(join(appRoot, 'public/manifest.webmanifest'))).toBe(false);
    expect(existsSync(join(appRoot, 'public/favicon.ico'))).toBe(false);
  });
});

describe('index.html', () => {
  const html = readFileSync(join(appRoot, 'src/index.html'), 'utf8');

  it('links the manifest (with the Access cookie) and the per-environment icons the Worker answers', () => {
    expect(html).toMatch(/<link rel="manifest" href="manifest\.webmanifest" crossorigin="use-credentials"/);
    expect(html).toMatch(/<link rel="icon" type="image\/x-icon" href="brand\/favicon\.ico"/);
    expect(html).toMatch(/<link rel="apple-touch-icon" sizes="180x180" href="brand\/apple-touch-icon\.png"/);
  });

  it('carries the iOS Home Screen meta tags', () => {
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes"');
    expect(html).toContain('<meta name="apple-mobile-web-app-title"');
    expect(html).toContain('<meta name="apple-mobile-web-app-status-bar-style"');
    expect(html).toMatch(/<meta name="viewport" content="[^"]*viewport-fit=cover/);
  });

  // #1184: `default` lets iOS paint the standalone status bar with theme-color, which follows the scheme at runtime
  // (ThemeColorSync); `black-translucent` would keep light text over the light scheme.
  it('lets theme-color paint the iOS status bar', () => {
    expect(html).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="default"');
  });

  // #1649: one look, so the pre-boot theme-color is the page colour of each scheme, the same `--bg` ThemeColorSync
  // reads at runtime.
  it('ships no skin in the markup and starts theme-color from the page colour of each scheme', () => {
    const tokens = readFileSync(join(appRoot, '../../libs/console/shared/ui/src/tokens/tokens.css'), 'utf8');
    const token = (selector: string, name: string) =>
      new RegExp(`${name}: (#[0-9a-f]{6});`).exec(tokens.slice(tokens.indexOf(`${selector} {`)))?.[1];
    expect(html).not.toContain('data-skin');
    expect(html).not.toContain('skin-init');
    const colours = {
      light: token("[data-theme='light']", '--bg'),
      dark: token("[data-theme='dark']", '--bg'),
    };
    for (const [scheme, colour] of Object.entries(colours)) {
      expect(colour).toMatch(/^#[0-9a-f]{6}$/);
      expect(html).toContain(
        `<meta name="theme-color" content="${colour}" media="(prefers-color-scheme: ${scheme})"`,
      );
    }
  });
});

describe('ngsw-config.json', () => {
  const config = readJson('ngsw-config.json') as NgswConfig;

  it('prefetches the app shell and lazy-loads the rest', () => {
    expect(config.index).toBe('/index.html');
    expect(config.assetGroups?.map((group) => group.name)).toEqual(['app', 'assets']);
  });

  it('never caches /api', () => {
    const patterns = [...(config.assetGroups ?? []), ...(config.dataGroups ?? [])].flatMap((group) => [
      ...(group.resources?.files ?? []),
      ...(group.resources?.urls ?? []),
      ...(group.urls ?? []),
    ]);

    const included = patterns.filter((pattern) => !pattern.startsWith('!'));
    expect(included.length).toBeGreaterThan(0);
    for (const pattern of included) {
      expect(pattern, `${pattern} would match /api/`).not.toMatch(/(^|\/)api(\/|$)/);
      expect(pattern, `${pattern} is a catch-all that would swallow /api/`).not.toMatch(
        /^\/\*\*$|^\/\*\*\/\*$/,
      );
    }
    expect(config.dataGroups ?? []).toEqual([]);
  });

  // #1555 (threat model F17): the lazy group's `/**/*.png` would otherwise match an api path that ends in an extension,
  // and a private file would outlive its deletion in the worker's cache.
  it('excludes /api from every asset group, so a private file is never stored', () => {
    expect(config.assetGroups?.length).toBeGreaterThan(0);
    for (const group of config.assetGroups ?? []) {
      expect(group.resources?.files, group.name).toContain('!/api/**');
    }
  });

  it('never hashes what the Worker answers per environment, or a dev or stage install would fail its hash check', () => {
    const files = (config.assetGroups ?? []).flatMap((group) => group.resources?.files ?? []);

    for (const path of ['/manifest.webmanifest', '/favicon.ico', '/brand/*', '/brand/**']) {
      expect(files).not.toContain(path);
    }
  });

  it('keeps /api out of the navigation fallback', () => {
    expect(config.navigationUrls).toContain('!/api/**');
  });

  // The design renderer (#780) is its own page in a sandboxed frame: the app shell must never answer for it.
  it('keeps the design renderer out of the navigation fallback', () => {
    expect(config.navigationUrls).toContain('!/design-renderer/**');
  });

  // Cloudflare's edge owns /cdn-cgi/: Access sets its cookie on /cdn-cgi/access/authorized, so a worker that answers
  // it with the app shell makes re-login impossible (#284).
  it('leaves /cdn-cgi/ to the network: out of the navigation fallback and of every group', () => {
    expect(config.navigationUrls).toContain('!/cdn-cgi/**');
    for (const group of [...(config.assetGroups ?? []), ...(config.dataGroups ?? [])]) {
      expect(group.resources?.files ?? [], group.name).toContain('!/cdn-cgi/**');
      for (const pattern of [...(group.resources?.urls ?? []), ...(group.urls ?? [])]) {
        expect(pattern, `${group.name}: ${pattern}`).not.toMatch(/^\/(\*\*|cdn-cgi)(\/|$)/);
      }
    }
  });
});

describe('service worker registration', () => {
  it('is enabled only for production builds and waits for stability', () => {
    expect(serviceWorkerOptions(true)).toEqual({
      enabled: true,
      registrationStrategy: 'registerWhenStable:30000',
    });
    expect(serviceWorkerOptions(false).enabled).toBe(false);
  });

  it('reaches the Angular service-worker provider unchanged', () => {
    TestBed.configureTestingModule({
      providers: [provideServiceWorker('ngsw-worker.js', serviceWorkerOptions(true))],
    });

    const options = TestBed.inject(SwRegistrationOptions);
    expect(options.enabled).toBe(true);
    expect(options.registrationStrategy).toBe('registerWhenStable:30000');
  });
});

/** `_headers` as path → header lines; rules are unindented lines, their headers the indented ones below. */
function headerRules(text: string): Map<string, string[]> {
  const rules = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      continue;
    }
    if (/^\s/.test(line)) {
      current?.push(line.trim());
    } else {
      current = [];
      rules.set(line.trim(), current);
    }
  }
  return rules;
}

// ngsw decides about updates from ngsw.json, the browser about the worker from ngsw-worker.js, and every new page
// starts from the shell: a stale copy of any of them keeps a device on an old version (#306).
describe('_headers: version metadata is never cached stale', () => {
  const rules = headerRules(readFileSync(join(appRoot, 'public/_headers'), 'utf8'));
  const isNoCache = (path: string): boolean => (rules.get(path) ?? []).includes('Cache-Control: no-cache');

  it.each(['/', '/index.html', '/ngsw.json', '/ngsw-worker.js', '/safety-worker.js'])(
    '%s is no-cache',
    (path) => {
      expect(isNoCache(path)).toBe(true);
    },
  );

  it('every client-side route answered with the shell is no-cache too', () => {
    for (const route of appRoutes) {
      const path = route.path ?? '';
      if (path === '' || path === '**') {
        continue;
      }
      const [first] = path.split('/');
      const isNested = path.includes('/') || route.children !== undefined || route.loadChildren !== undefined;
      if (!path.includes(':')) {
        expect(isNoCache(`/${path}`), `/${path}`).toBe(true);
      }
      if (isNested) {
        expect(isNoCache(`/${first}/*`), `/${first}/*`).toBe(true);
      }
    }
  });

  it('leaves hashed files to the default caching', () => {
    for (const [path, lines] of rules) {
      if (lines.some((line) => line.startsWith('Cache-Control'))) {
        // The hashed files sit at the root: a splat there, or on an extension, would reach them.
        expect(path, `${path} would cover hashed files`).not.toMatch(/^\/\*|\*\./);
      }
    }
  });
});
