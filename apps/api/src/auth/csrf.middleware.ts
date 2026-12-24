import type { MiddlewareHandler } from 'hono';
import { problem, routePatternOf, type WorkerHonoEnv } from '@worker/core';
import type { ApiEnv } from '../env';

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

function isJsonMediaType(contentType: string): boolean {
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

/**
 * The one write that is not JSON (#1555, threat model F10): a part of an attachment upload, `PUT` of exactly
 * `/api/v1/projects/<slug>/attachments/<ULID>/parts/<1–40>`, as `application/octet-stream` and nothing else. The
 * middleware runs before routing, so the path is matched whole here. The same-origin check above still binds it;
 * `text/plain`, a form or a missing type stays 415, so a cross-site form still cannot send it.
 */
const ATTACHMENT_PART_PATH =
  /^\/api\/v1\/projects\/[a-z0-9][a-z0-9-]{1,38}\/attachments\/[0-9A-HJKMNP-TV-Z]{26}\/parts\/(?:[1-9]|[1-3][0-9]|40)$/;

function isAttachmentPart(request: Request, path: string, contentType: string | undefined): boolean {
  const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase();
  return (
    request.method === 'PUT' && ATTACHMENT_PART_PATH.test(path) && mediaType === 'application/octet-stream'
  );
}

function hasBody(request: Request): boolean {
  return request.body !== null && request.headers.get('content-length') !== '0';
}

/**
 * Access injects a valid JWT for any request that carries its cookie — including a cross-site form POST from a
 * page the owner happens to open — so a verified token proves the browser, not the intent (threat model #8,
 * row 5). Writes must come from our own origin, and bodies must be JSON, which a cross-site form cannot send
 * without a CORS preflight; this Worker never answers a preflight with CORS headers.
 */
export const csrfMiddleware: MiddlewareHandler<WorkerHonoEnv<ApiEnv>> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method)) {
    await next();
    return;
  }

  const fetchSite = c.req.header('Sec-Fetch-Site');
  const origin = c.req.header('Origin');
  // Browsers that send Sec-Fetch-Site are judged by it alone; older ones by an Origin equal to our own.
  const isSameOrigin =
    fetchSite !== undefined ? fetchSite === 'same-origin' : origin === new URL(c.req.url).origin;
  // A job or a runner authenticates by an `Authorization` bearer, which no cross-site page can attach without a
  // preflight we never answer; only a bearer identity is exempt (ADR 0006 decision 8, R4; ADR 0008 decision 3),
  // never a cookie-borne one. Enrolment carries no identity at all, so a cross-site POST could gain nothing by it.
  const kind = c.get('identity').kind;
  const isBearerIdentity = kind === 'job' || kind === 'runner' || kind === 'enrolment';
  if (!isSameOrigin && !isBearerIdentity) {
    c.get('logger').warn('write rejected', {
      reason: 'csrf',
      method: c.req.method,
      route: routePatternOf(c),
    });
    return problem(c, { type: 'csrf', title: 'Forbidden', status: 403 });
  }

  const contentType = c.req.header('Content-Type');
  const isAcceptableBody =
    isAttachmentPart(c.req.raw, c.req.path, contentType) ||
    (contentType === undefined ? !hasBody(c.req.raw) : isJsonMediaType(contentType));
  if (!isAcceptableBody) {
    return problem(c, {
      type: 'unsupported-media-type',
      title: 'Unsupported Media Type',
      status: 415,
      detail: 'Request bodies must be application/json.',
    });
  }

  await next();
  return;
};
