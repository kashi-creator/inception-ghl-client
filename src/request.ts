import { GhlClientError } from './errors.js';

export const API_BASE = 'https://services.leadconnectorhq.com';
export const API_VERSION = '2021-07-28';

export type FetchLike = (url: string, init?: any) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export interface RequestRuntime {
  pit: string;
  baseUrl: string;
  apiVersion: string;
  fetchImpl: FetchLike;
  bucket: TokenBucket;
  maxRetries: number;
  baseBackoffMs: number;
  debug: boolean;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  /** When true, skip retries entirely (used by tests / probes). */
  noRetry?: boolean;
}

export interface ParsedResponse<T> {
  status: number;
  body: T;
  requestId: string | undefined;
}

/**
 * Token bucket: refills at `rate` tokens/second up to `burst`. Each
 * `acquire()` consumes one token; if none are available it waits.
 *
 * GHL caps the location at ~100 req / 10s. Defaulting to rate=10, burst=100
 * keeps the steady-state at 10/s and absorbs short bursts up to 100.
 */
export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  constructor(
    readonly rate: number,
    readonly burst: number,
    private readonly now: () => number = () => Date.now(),
    private readonly sleepFn: (ms: number) => Promise<void> = sleep,
  ) {
    this.tokens = burst;
    this.lastRefill = now();
  }

  async acquire(): Promise<void> {
    while (true) {
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      const needed = 1 - this.tokens;
      const waitMs = Math.max(1, Math.ceil((needed / this.rate) * 1000));
      await this.sleepFn(waitMs);
    }
  }

  private refill(): void {
    const t = this.now();
    const elapsedSec = (t - this.lastRefill) / 1000;
    if (elapsedSec <= 0) return;
    this.tokens = Math.min(this.burst, this.tokens + elapsedSec * this.rate);
    this.lastRefill = t;
  }

  /** For diagnostics/tests only. */
  get available(): number {
    this.refill();
    return this.tokens;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function buildUrl(base: string, path: string, query?: Record<string, string | number | undefined>): string {
  const url = new URL(path.startsWith('/') ? path : `/${path}`, base);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined) continue;
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function backoffDelay(attempt: number, baseMs: number, retryAfterSec: number | undefined): number {
  if (retryAfterSec && Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    return Math.min(retryAfterSec * 1000, 30_000);
  }
  // Exponential: base * 2^attempt, capped at 8s. Attempt is 0-indexed.
  const exp = baseMs * Math.pow(2, attempt);
  const jitter = Math.random() * baseMs;
  return Math.min(8_000, exp + jitter);
}

function parseRetryAfter(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const asInt = Number.parseInt(headerValue, 10);
  if (!Number.isNaN(asInt)) return asInt;
  const asDate = Date.parse(headerValue);
  if (!Number.isNaN(asDate)) {
    return Math.max(0, Math.ceil((asDate - Date.now()) / 1000));
  }
  return undefined;
}

/**
 * Single internal entry point for every HTTP call to GHL.
 * - Adds Bearer + Version headers
 * - Acquires a rate-limit token before sending
 * - Retries 429 + 5xx with exponential backoff (max retries from runtime)
 * - Throws GhlClientError on non-2xx after retries exhausted
 * - Never includes the PIT in error messages
 */
export async function request<T = unknown>(
  rt: RequestRuntime,
  path: string,
  opts: RequestOptions = {},
): Promise<ParsedResponse<T>> {
  const method = (opts.method ?? 'GET').toUpperCase();
  const url = buildUrl(rt.baseUrl, path, opts.query);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${rt.pit}`,
    Version: rt.apiVersion,
    Accept: 'application/json',
  };
  let bodyStr: string | undefined;
  if (opts.body !== undefined && method !== 'GET' && method !== 'HEAD') {
    bodyStr = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
  }

  const maxAttempts = opts.noRetry ? 1 : rt.maxRetries + 1;
  let lastErr: GhlClientError | undefined;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await rt.bucket.acquire();

    if (rt.debug) {
      // No PIT, no headers — just method + path. Stderr to keep stdout clean.
      process.stderr.write(`[ghl-client] ${method} ${path} attempt=${attempt + 1}\n`);
    }

    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await rt.fetchImpl(url, { method, headers, body: bodyStr });
    } catch (err) {
      // Network error — treated like 5xx for retry purposes.
      lastErr = new GhlClientError({
        message: `Network error calling GHL ${method} ${path}: ${(err as Error).message}`,
        status: 0,
        endpoint: path,
        method,
      });
      if (attempt < maxAttempts - 1) {
        await sleep(backoffDelay(attempt, rt.baseBackoffMs, undefined));
        continue;
      }
      throw lastErr;
    }

    const text = await res.text();
    let parsed: any = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    const requestId = res.headers.get('x-request-id') ?? res.headers.get('traceid') ?? undefined;

    if (res.ok) {
      return { status: res.status, body: parsed as T, requestId };
    }

    const isRetriable = res.status === 429 || (res.status >= 500 && res.status <= 599);
    const message = `GHL ${method} ${path} failed: HTTP ${res.status}${
      typeof parsed === 'object' && parsed?.message ? ` — ${String(parsed.message)}` : ''
    }`;
    lastErr = new GhlClientError({
      message,
      status: res.status,
      endpoint: path,
      method,
      requestId,
      body: parsed,
    });

    if (!isRetriable || attempt >= maxAttempts - 1) {
      throw lastErr;
    }

    const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
    await sleep(backoffDelay(attempt, rt.baseBackoffMs, retryAfter));
  }

  // Defensive — loop above either returns or throws.
  throw lastErr ?? new GhlClientError({
    message: `GHL ${method} ${path} failed with no response`,
    status: 0,
    endpoint: path,
    method,
  });
}
