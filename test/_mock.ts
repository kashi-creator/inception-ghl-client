import type { FetchLike } from '../src/request.js';

export interface MockCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

export interface MockHandler {
  match: (call: MockCall) => boolean;
  respond: (call: MockCall, attempt: number) =>
    | { status: number; body?: unknown; headers?: Record<string, string> }
    | Promise<{ status: number; body?: unknown; headers?: Record<string, string> }>;
}

export interface MockFetch {
  fetch: FetchLike;
  calls: MockCall[];
  callCounts: Map<string, number>;
}

/**
 * Builds a fetch double. Each handler is checked in order; first match wins.
 * Tests can inspect `mock.calls` and `mock.callCounts` after the run.
 */
export function makeMockFetch(handlers: MockHandler[]): MockFetch {
  const calls: MockCall[] = [];
  const callCounts = new Map<string, number>();

  const fetch: FetchLike = async (url, init) => {
    const headers: Record<string, string> = {};
    if (init?.headers) {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        headers[k] = v;
      }
    }
    let body: any = undefined;
    if (init?.body) {
      try {
        body = JSON.parse(init.body as string);
      } catch {
        body = init.body;
      }
    }
    const call: MockCall = {
      url: typeof url === 'string' ? url : String(url),
      method: (init?.method ?? 'GET').toUpperCase(),
      headers,
      body,
    };
    calls.push(call);

    const handler = handlers.find((h) => h.match(call));
    if (!handler) {
      throw new Error(`mock fetch: no handler matched ${call.method} ${call.url}`);
    }
    const sig = `${call.method} ${call.url}`;
    const attempt = callCounts.get(sig) ?? 0;
    callCounts.set(sig, attempt + 1);

    const r = await handler.respond(call, attempt);
    const respHeaders = new Map<string, string>();
    if (r.headers) {
      for (const [k, v] of Object.entries(r.headers)) respHeaders.set(k.toLowerCase(), v);
    }
    const text = r.body === undefined ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: (n: string) => respHeaders.get(n.toLowerCase()) ?? null },
      text: async () => text,
    };
  };

  return { fetch, calls, callCounts };
}

export const TEST_LOCATION_ID = 'oPTc9Dv3gSsB3uQmYdBd';
export const TEST_PIT = 'pit-test-fake-not-a-real-token';
