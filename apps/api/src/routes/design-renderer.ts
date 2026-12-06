import { Hono } from 'hono';
import { DESIGN_RENDERER_PATH } from '@shared/contracts';
import { problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import type { ApiEnv } from '../env';

/**
 * The design renderer's page (#780 S3), the one document the console frames from its own origin, in
 * `<iframe sandbox="allow-scripts">`. It is built as one self-contained file (apps/design-renderer/scripts/
 * inline-page.mjs: script, styles and fonts inline) because its opaque origin sends no cookies, so Access would refuse
 * any file it fetched. The Worker answers it, and not the assets layer, because the CSP names the script by its
 * build-time hash, which a static `_headers` rule cannot know.
 *
 * The page's own policy: no network at all (`default-src 'none'`, `connect-src 'none'`), only its inline script,
 * framed only by the console (`frame-ancestors 'self'`), and sandboxed even when opened directly (`sandbox
 * allow-scripts`), so it never runs with the console's origin.
 */
export const DESIGN_RENDERER_PAGE_ASSET = `${DESIGN_RENDERER_PATH}page.json`;

const SCRIPT_HASH = /^'sha256-[A-Za-z0-9+/]{43}='$/;

interface RendererPage {
  readonly html: string;
  readonly scriptHash: string;
}

function isRendererPage(value: unknown): value is RendererPage {
  if (typeof value !== 'object' || value === null) return false;
  const page = value as Record<string, unknown>;
  return (
    typeof page['html'] === 'string' &&
    typeof page['scriptHash'] === 'string' &&
    SCRIPT_HASH.test(page['scriptHash'])
  );
}

export function rendererPolicyOf(scriptHash: string): string {
  return [
    "default-src 'none'",
    `script-src ${scriptHash}`,
    // Angular adds component styles as <style> elements at run time; nothing can load through it (no network).
    "style-src 'unsafe-inline'",
    'font-src data:',
    'img-src data:',
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
    'sandbox allow-scripts',
  ].join('; ');
}

// Per isolate: the page changes only with a deploy, and its hash makes the ETag.
let cachedTag: { readonly html: string; readonly etag: string } | null = null;

async function etagOf(html: string): Promise<string> {
  if (cachedTag?.html === html) return cachedTag.etag;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html));
  const hex = [...new Uint8Array(digest).slice(0, 16)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  cachedTag = { html, etag: `"${hex}"` };
  return cachedTag.etag;
}

type PageRead =
  | { readonly page: RendererPage }
  | { readonly missing: 'asset' | 'shape'; readonly status: number; readonly contentType: string };

async function pageOf(c: WorkerContext<ApiEnv>): Promise<PageRead> {
  const asset = await c.env.ASSETS.fetch(new Request(new URL(DESIGN_RENDERER_PAGE_ASSET, c.req.url)));
  const contentType = asset.headers.get('Content-Type') ?? '';
  // The assets layer answers a missing file with the SPA shell (200, text/html): only the JSON counts.
  if (!asset.ok || !contentType.includes('json')) {
    return { missing: 'asset', status: asset.status, contentType };
  }
  const page: unknown = await asset.json();
  return isRendererPage(page) ? { page } : { missing: 'shape', status: asset.status, contentType };
}

export const designRendererRoutes = new Hono<WorkerHonoEnv<ApiEnv>>();

async function servePage(c: WorkerContext<ApiEnv>): Promise<Response> {
  const read = await pageOf(c);
  if (!('page' in read)) {
    // What the assets layer answered, so a broken deploy is told apart from a malformed build; never the body.
    c.get('logger').error('design renderer page missing or malformed in the build', {
      missing: read.missing,
      status: read.status,
      contentType: read.contentType,
    });
    return problem(c, { type: 'not-found', title: 'Not Found', status: 404 });
  }
  const page = read.page;
  const etag = await etagOf(page.html);
  const headers = {
    'Content-Security-Policy': rendererPolicyOf(page.scriptHash),
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-cache',
    ETag: etag,
  };
  if (c.req.header('If-None-Match') === etag) {
    return c.body(null, 304, headers);
  }
  return c.body(page.html, 200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
}

// Both spellings: the frame asks for the path with its slash, a hand-typed URL may drop it.
designRendererRoutes.get(DESIGN_RENDERER_PATH, servePage);
designRendererRoutes.get(DESIGN_RENDERER_PATH.slice(0, -1), servePage);

// run_worker_first sends all of /design-renderer/* here; nothing else under it is served, the page's JSON included.
designRendererRoutes.all(`${DESIGN_RENDERER_PATH}:rest{.+}`, (c) =>
  problem(c, { type: 'not-found', title: 'Not Found', status: 404 }),
);
