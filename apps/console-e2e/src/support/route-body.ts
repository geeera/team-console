import type { APIResponse, Page, Route } from '@playwright/test';

/**
 * The one way a spec reads the Worker's answer as it passes through `page.route` or `context.route`.
 *
 * `route.fetch()` + `response.json()` + `route.fulfill({ response })` races the context closing: Playwright clears a
 * fetch body on disposal, so a late `fulfill({ response })` throws «Response has been disposed» (#1487). The body is
 * read once here and handed back to `fulfill` as bytes, so the browser gets exactly what the spec parsed. `fetchRoute`
 * takes `route.fetch`'s own options (`headers`, `maxRedirects`) for the rarer handler that must change the outgoing
 * request too (`access-headers.ts`'s context-wide route, #1504 item 2) — the race is the same either way.
 */

/** A fetched answer whose body has been read once. */
export interface FetchedRoute {
  readonly response: APIResponse;
  readonly body: Buffer;
  text(): string;
  json<T = unknown>(): T;
}

/** What `fulfill` needs to forward the answer untouched. */
export interface ForwardedBody {
  readonly response: APIResponse;
  readonly body: Buffer;
}

export async function fetchRoute(
  route: Route,
  options?: { headers?: Record<string, string>; maxRedirects?: number },
): Promise<FetchedRoute> {
  const response = await route.fetch(options);
  const body = await response.body();
  return {
    response,
    body,
    text: () => body.toString('utf8'),
    json: <T = unknown>() => JSON.parse(body.toString('utf8')) as T,
  };
}

export function forwarded(fetched: FetchedRoute): ForwardedBody {
  return { response: fetched.response, body: fetched.body };
}

/** Lets the real answer through and hands the spec what it carried (status, body) on the way. */
export async function observeRoute(
  route: Route,
  observe: (fetched: FetchedRoute) => void | Promise<void>,
): Promise<void> {
  const fetched = await fetchRoute(route);
  await observe(fetched);
  await route.fulfill(forwarded(fetched));
}

/** Answers with the real response's status and headers and a JSON body made from the real one. */
export async function rewriteJson<T>(
  route: Route,
  change: (body: T, fetched: FetchedRoute) => unknown,
): Promise<void> {
  const fetched = await fetchRoute(route);
  await route.fulfill({ response: fetched.response, json: change(fetched.json<T>(), fetched) });
}

/** Holds one read of `/api/v1` back until the returned function is called; a `status` then answers it instead. */
export async function holdRead(page: Page, path: string, status?: number): Promise<() => void> {
  let release = (): void => undefined;
  const isReleased = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === `/api/v1/${path}`,
    async (route) => {
      await isReleased;
      await (status === undefined ? route.continue() : route.fulfill({ status, json: {} }));
    },
  );
  return release;
}
