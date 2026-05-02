/**
 * Error class for every failure surfaced by the GHL client.
 *
 * Carries enough context for callers to log + decide what to do, but
 * NEVER includes the PIT or Authorization header in any field. The
 * request body is included; if a future endpoint requires the caller to
 * pass a credential in the body, sanitize it at the call site before
 * letting it reach this error.
 */
export class GhlClientError extends Error {
  override readonly name = 'GhlClientError';
  readonly status: number;
  readonly endpoint: string;
  readonly method: string;
  readonly requestId: string | undefined;
  readonly body: unknown;

  constructor(opts: {
    message: string;
    status: number;
    endpoint: string;
    method: string;
    requestId?: string | undefined;
    body?: unknown;
  }) {
    super(opts.message);
    this.status = opts.status;
    this.endpoint = opts.endpoint;
    this.method = opts.method;
    this.requestId = opts.requestId;
    this.body = opts.body;
  }
}
