import type { APIResponse, Route } from '@playwright/test';

/**
 * The one way a spec reads the Worker's answer as it passes through `page.route`.
 *
 * `route.fetch()` + `response.json()` + `route.fulfill({ response })` races the context closing: Playwright clears a
 * fetch body on disposal, so a late `fulfill({ response })` throws «Response has been disposed» (#1487). The body is
 * read once here and handed back to `fulfill` as bytes, so the browser gets exactly what the spec parsed.
 */

/** A fetched answer whose body has been read once. */
export interface FetchedRoute {
  readonly response: APIResponse;
  readonly body: Buffer;
  text(): string;
  json<T>(): T;
}

/** What `fulfill` needs to forward the answer untouched. */
export interface ForwardedBody {
  readonly response: APIResponse;
  readonly body: Buffer;
}

export async function fetchRoute(route: Route): Promise<FetchedRoute> {
  const response = await route.fetch();
  const body = await response.body();
  return {
    response,
    body,
    text: () => body.toString('utf8'),
    json: <T>() => JSON.parse(body.toString('utf8')) as T,
  };
}

export function forwarded(fetched: FetchedRoute): ForwardedBody {
  return { response: fetched.response, body: fetched.body };
}

/** Lets the real answer through and hands the spec what it carried (status, body) on the way. */
export async function observeRoute(route: Route, observe: (fetched: FetchedRoute) => void | Promise<void>): Promise<void> {
  const fetched = await fetchRoute(route);
  await observe(fetched);
  await route.fulfill(forwarded(fetched));
}

/** Answers with the real response's status and headers and a JSON body made from the real one. */
export async function rewriteJson<T>(route: Route, change: (body: T, fetched: FetchedRoute) => unknown): Promise<void> {
  const fetched = await fetchRoute(route);
  await route.fulfill({ response: fetched.response, json: change(fetched.json<T>(), fetched) });
}

/** Runs the request for real and then drops the answer, as a connection that died after the Worker wrote. */
export async function sendThenDrop(route: Route, error: Parameters<Route['abort']>[0]): Promise<void> {
  await route.fetch();
  await route.abort(error);
}
