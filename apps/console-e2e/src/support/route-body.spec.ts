import type { APIResponse, Route } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { fetchRoute, forwarded, observeRoute, rewriteJson } from './route-body';

function routeAnswering(payload: unknown) {
  const raw = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  const body = vi.fn(async () => raw);
  const response = { body, status: () => 200 } as unknown as APIResponse;
  const route = {
    fetch: vi.fn(async () => response),
    fulfill: vi.fn(async () => undefined),
  };
  return { route: route as unknown as Route, raw, response, calls: route, body };
}

describe('fetchRoute', () => {
  it('reads the body once and parses it as text and as JSON', async () => {
    const { route, body } = routeAnswering({ a: 1 });
    const fetched = await fetchRoute(route);
    expect(fetched.text()).toBe('{"a":1}');
    expect(fetched.json<{ a: number }>()).toEqual({ a: 1 });
    expect(body).toHaveBeenCalledTimes(1);
  });

  it('passes its options straight to route.fetch (a handler that must change the outgoing request too)', async () => {
    const { route, calls } = routeAnswering({ a: 1 });
    const options = { headers: { 'x-test': '1' }, maxRedirects: 0 };
    await fetchRoute(route, options);
    expect(calls.fetch).toHaveBeenCalledWith(options);
  });
});

describe('observeRoute', () => {
  it('hands the answer to the spec and fulfils with the same bytes it read', async () => {
    const { route, raw, response, calls } = routeAnswering({ ok: true });
    const seen: unknown[] = [];
    await observeRoute(route, (fetched) => {
      seen.push(fetched.json());
    });
    expect(seen).toEqual([{ ok: true }]);
    expect(calls.fulfill).toHaveBeenCalledWith({ response, body: raw });
  });

  it('does not fulfil when the observer throws', async () => {
    const { route, calls } = routeAnswering({});
    await expect(
      observeRoute(route, () => {
        throw new Error('assertion');
      }),
    ).rejects.toThrow('assertion');
    expect(calls.fulfill).not.toHaveBeenCalled();
  });
});

describe('rewriteJson', () => {
  it('fulfils with the real response and the changed JSON', async () => {
    const { route, response, calls } = routeAnswering({ n: 1 });
    await rewriteJson<{ n: number }>(route, (body) => ({ n: body.n + 1 }));
    expect(calls.fulfill).toHaveBeenCalledWith({ response, json: { n: 2 } });
  });
});

describe('forwarded', () => {
  it('keeps only the response and its bytes', async () => {
    const { route, raw, response } = routeAnswering('x');
    expect(forwarded(await fetchRoute(route))).toEqual({ response, body: raw });
  });
});
