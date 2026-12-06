import { SELF } from 'cloudflare:test';

// The page comes from test-assets/design-renderer/page.json, the shape apps/design-renderer/scripts/inline-page.mjs
// writes into the console build.
const ORIGIN = 'http://api.test';
const PAGE = `${ORIGIN}/design-renderer/`;

function directivesOf(response: Response): Map<string, readonly string[]> {
  const directives = new Map<string, readonly string[]>();
  for (const part of (response.headers.get('content-security-policy') ?? '').split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name !== undefined && name !== '') directives.set(name, sources);
  }
  return directives;
}

describe('the design renderer page (#780 S3)', () => {
  it('is the built page with a policy of its own: no network, its one script, framed by the console only', async () => {
    const response = await SELF.fetch(PAGE);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    await expect(response.text()).resolves.toContain('<tc-renderer-root>');
    const csp = directivesOf(response);
    expect(csp.get('default-src')).toEqual(["'none'"]);
    expect(csp.get('script-src')).toHaveLength(1);
    expect(csp.get('script-src')?.[0]).toMatch(/^'sha256-[A-Za-z0-9+/]{43}='$/);
    expect(csp.get('connect-src')).toEqual(["'none'"]);
    expect(csp.get('frame-src')).toEqual(["'none'"]);
    expect(csp.get('font-src')).toEqual(['data:']);
    expect(csp.get('img-src')).toEqual(['data:']);
    expect(csp.get('form-action')).toEqual(["'none'"]);
    expect(csp.get('base-uri')).toEqual(["'none'"]);
    expect(csp.get('frame-ancestors')).toEqual(["'self'"]);
    // Sandboxed even when opened directly: never the console's origin, with or without the frame.
    expect(csp.get('sandbox')).toEqual(['allow-scripts']);
    expect(response.headers.get('x-frame-options')).toBeNull();
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-cache');
  });

  it('never allows eval or inline script by anything but the hash', async () => {
    const csp = directivesOf(await SELF.fetch(PAGE));

    for (const [name, sources] of csp) {
      expect(sources, name).not.toContain("'unsafe-eval'");
      expect(sources, name).not.toContain("'wasm-unsafe-eval'");
      if (name !== 'frame-ancestors') {
        expect(sources, name).not.toContain("'self'");
      }
    }
    expect(csp.get('script-src')).not.toContain("'unsafe-inline'");
  });

  it('answers a revalidation with 304 by its ETag', async () => {
    const first = await SELF.fetch(PAGE);
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);

    const again = await SELF.fetch(PAGE, { headers: { 'If-None-Match': etag ?? '' } });
    expect(again.status).toBe(304);
    expect(directivesOf(again).get('sandbox')).toEqual(['allow-scripts']);
  });

  it.each(['/design-renderer/page.json', '/design-renderer/main.js', '/design-renderer/x/y'])(
    'serves nothing else under the path: %s is a 404, never the SPA shell',
    async (path) => {
      const response = await SELF.fetch(`${ORIGIN}${path}`);

      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toContain('problem+json');
    },
  );
});
