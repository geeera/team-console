import type { Context } from 'hono';
import { routePath } from 'hono/route';

/** What a log line keeps of a caught error (#859). */
export interface LoggedError {
  readonly name: string;
  readonly message: string;
}

/**
 * A caught error reduced to its name and message for a log line (#859): no stack, no cause and none of its own
 * fields (a GitHub problem detail, a response body), which may carry a tenant's data once Workers Logs keeps every
 * line. A thrown non-`Error` is named by its type only, never stringified. The logger still redacts the message.
 */
export function errorFieldsOf(error: unknown): LoggedError {
  if (error instanceof Error) {
    return { name: error.name, message: error.message };
  }
  return { name: 'non-error', message: typeof error };
}

/**
 * The registered pattern of the route a request matched (`/api/v1/projects/:slug/issues`), for a log line in place
 * of the request path (#859): the path carries project slugs and ids, the pattern only says which route it was. The
 * last matched route is the endpoint even from a middleware; a request no route matched logs `unmatched`.
 */
export function routePatternOf(c: Context): string {
  const pattern = routePath(c, -1);
  return pattern === '' ? 'unmatched' : pattern;
}
