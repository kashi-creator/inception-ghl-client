import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TokenBucket, request, type RequestRuntime } from '../src/request.js';
import { GhlClientError } from '../src/errors.js';
import { makeMockFetch, TEST_PIT } from './_mock.js';

function rt(opts: Partial<RequestRuntime> & Pick<RequestRuntime, 'fetchImpl'>): RequestRuntime {
  return {
    pit: TEST_PIT,
    baseUrl: 'https://services.leadconnectorhq.com',
    apiVersion: '2021-07-28',
    bucket: opts.bucket ?? new TokenBucket(1000, 1000), // unconstrained for tests
    maxRetries: opts.maxRetries ?? 3,
    baseBackoffMs: opts.baseBackoffMs ?? 1, // tight loops in tests
    debug: false,
    ...opts,
  };
}

describe('request()', () => {
  it('sends Bearer + Version headers on every call', async () => {
    const m = makeMockFetch([
      { match: () => true, respond: () => ({ status: 200, body: { ok: true } }) },
    ]);
    await request(rt({ fetchImpl: m.fetch }), '/locations/X');
    assert.equal(m.calls[0]?.headers.Authorization, `Bearer ${TEST_PIT}`);
    assert.equal(m.calls[0]?.headers.Version, '2021-07-28');
    assert.equal(m.calls[0]?.headers.Accept, 'application/json');
  });

  it('serializes JSON body and sets Content-Type for POST', async () => {
    const m = makeMockFetch([
      { match: () => true, respond: () => ({ status: 200, body: { ok: true } }) },
    ]);
    await request(rt({ fetchImpl: m.fetch }), '/contacts/upsert', {
      method: 'POST',
      body: { email: 'x@y.com' },
    });
    assert.equal(m.calls[0]?.method, 'POST');
    assert.equal(m.calls[0]?.headers['Content-Type'], 'application/json');
    assert.deepEqual(m.calls[0]?.body, { email: 'x@y.com' });
  });

  it('appends query parameters', async () => {
    const m = makeMockFetch([
      { match: () => true, respond: () => ({ status: 200 }) },
    ]);
    await request(rt({ fetchImpl: m.fetch }), '/contacts/search/duplicate', {
      query: { locationId: 'L', email: 'a@b.com' },
    });
    const url = new URL(m.calls[0]!.url);
    assert.equal(url.searchParams.get('locationId'), 'L');
    assert.equal(url.searchParams.get('email'), 'a@b.com');
  });

  it('retries on 429 and eventually succeeds', async () => {
    const m = makeMockFetch([
      {
        match: () => true,
        respond: (_c, attempt) =>
          attempt < 2
            ? { status: 429, body: { message: 'slow down' } }
            : { status: 200, body: { ok: true } },
      },
    ]);
    const res = await request<any>(rt({ fetchImpl: m.fetch }), '/x');
    assert.equal(res.body.ok, true);
    assert.equal(m.calls.length, 3);
  });

  it('retries on 500 and throws after exhausting attempts', async () => {
    const m = makeMockFetch([
      { match: () => true, respond: () => ({ status: 500, body: { message: 'boom' } }) },
    ]);
    await assert.rejects(
      () => request(rt({ fetchImpl: m.fetch, maxRetries: 3 }), '/x'),
      (err) => err instanceof GhlClientError && err.status === 500,
    );
    // 1 initial + 3 retries = 4 attempts
    assert.equal(m.calls.length, 4);
  });

  it('does NOT retry on 400', async () => {
    const m = makeMockFetch([
      { match: () => true, respond: () => ({ status: 400, body: { message: 'bad input' } }) },
    ]);
    await assert.rejects(
      () => request(rt({ fetchImpl: m.fetch }), '/x'),
      (err) => err instanceof GhlClientError && err.status === 400,
    );
    assert.equal(m.calls.length, 1);
  });

  it('honors Retry-After (seconds) header on 429', async () => {
    const m = makeMockFetch([
      {
        match: () => true,
        respond: (_c, attempt) =>
          attempt === 0
            ? { status: 429, body: {}, headers: { 'retry-after': '0' } }
            : { status: 200, body: { ok: true } },
      },
    ]);
    const res = await request<any>(rt({ fetchImpl: m.fetch }), '/x');
    assert.equal(res.body.ok, true);
    assert.equal(m.calls.length, 2);
  });

  it('NEVER includes the PIT in the error message or properties', async () => {
    const m = makeMockFetch([
      { match: () => true, respond: () => ({ status: 400, body: { message: 'no' } }) },
    ]);
    try {
      await request(rt({ fetchImpl: m.fetch }), '/x', { method: 'POST', body: { y: 1 } });
      assert.fail('expected throw');
    } catch (err) {
      const e = err as GhlClientError;
      const haystack = `${e.message}|${JSON.stringify(e)}`;
      assert.ok(!haystack.includes(TEST_PIT), 'error should not leak PIT');
      assert.ok(!haystack.toLowerCase().includes('authorization'), 'error should not leak Authorization header');
    }
  });

  it('extracts requestId from x-request-id header', async () => {
    const m = makeMockFetch([
      {
        match: () => true,
        respond: () => ({
          status: 500,
          body: { message: 'boom' },
          headers: { 'x-request-id': 'req-abc-123' },
        }),
      },
    ]);
    try {
      await request(rt({ fetchImpl: m.fetch, maxRetries: 0 }), '/x');
      assert.fail('expected throw');
    } catch (err) {
      assert.equal((err as GhlClientError).requestId, 'req-abc-123');
    }
  });
});

describe('TokenBucket', () => {
  it('allows burst then enforces rate', async () => {
    let now = 0;
    const sleeps: number[] = [];
    const b = new TokenBucket(
      10, // 10/s
      3, // burst 3
      () => now,
      (ms) => {
        sleeps.push(ms);
        now += ms;
        return Promise.resolve();
      },
    );
    // First 3 should not sleep.
    for (let i = 0; i < 3; i++) await b.acquire();
    assert.equal(sleeps.length, 0);
    // 4th call should sleep ~100ms (1 token at 10/s).
    await b.acquire();
    assert.equal(sleeps.length, 1);
    assert.ok(sleeps[0]! >= 100, `expected >=100ms, got ${sleeps[0]}`);
  });

  it('refills proportionally to elapsed time', async () => {
    let now = 1000;
    const b = new TokenBucket(
      10,
      5,
      () => now,
      () => Promise.resolve(),
    );
    for (let i = 0; i < 5; i++) await b.acquire();
    assert.ok(b.available < 1);
    now += 500; // 0.5s @ 10/s = 5 tokens
    assert.ok(b.available >= 4.99, `expected ~5 tokens after 500ms, got ${b.available}`);
  });
});
