import { fetch as undiciFetch } from 'undici';
import {
  API_BASE,
  API_VERSION,
  TokenBucket,
  type FetchLike,
  type RequestRuntime,
} from './request.js';
import {
  CUSTOM_FIELD_IDS,
  PIPELINE_IDS,
  TAGS,
  type CustomFieldKey,
  type CustomFieldValues,
  type PipelineKey,
  type PipelineStage,
  type Tag,
} from './schema.js';
import {
  addTags,
  findContactByEmail,
  findContactByPhone,
  removeTags,
  setCustomFields,
  updateContact,
  upsertContact,
  type Contact,
  type UpdateContactInput,
  type UpsertContactInput,
  type UpsertContactResult,
} from './contacts.js';
import {
  PipelineCache,
  createOpportunity,
  moveOpportunity,
  type CreateOpportunityInput,
  type MoveOpportunityInput,
  type OpportunityResult,
} from './opportunities.js';

export interface GhlClientOptions {
  /** Private Integration Token, prefix `pit-`. Pass via env var, never commit. */
  pit: string;
  /** GHL sub-account location ID. */
  locationId: string;
  /** Override the API base. Defaults to https://services.leadconnectorhq.com. */
  baseUrl?: string;
  /** Override the API version header. Defaults to 2021-07-28. */
  apiVersion?: string;
  /** Inject a custom fetch (e.g. for tests). Defaults to undici.fetch. */
  fetch?: FetchLike;
  /** Token-bucket rate. Defaults to 10 tokens/sec, burst 100. */
  rate?: { perSecond: number; burst: number };
  /** Max retries for 429/5xx. Defaults to 3. */
  maxRetries?: number;
  /** Base backoff in ms (exponential, jittered). Defaults to 250. */
  baseBackoffMs?: number;
  /**
   * Run schema-drift detection on construction. Defaults to true outside
   * production. Logs a single-line warning to stderr for each drift; never
   * throws.
   */
  detectSchemaDrift?: boolean;
}

export interface GhlClient {
  // Contacts
  upsertContact(input: UpsertContactInput): Promise<UpsertContactResult>;
  findContactByEmail(email: string): Promise<Contact | null>;
  findContactByPhone(phone: string): Promise<Contact | null>;
  updateContact(contactId: string, input: UpdateContactInput): Promise<void>;
  addTags(contactId: string, tags: readonly Tag[]): Promise<void>;
  removeTags(contactId: string, tags: readonly Tag[]): Promise<void>;
  setCustomFields(contactId: string, values: CustomFieldValues): Promise<void>;
  // Opportunities
  createOpportunity<P extends PipelineKey>(
    input: CreateOpportunityInput<P>,
  ): Promise<OpportunityResult>;
  moveOpportunity<P extends PipelineKey>(
    opportunityId: string,
    input: MoveOpportunityInput<P>,
  ): Promise<OpportunityResult>;
}

const defaultFetch: FetchLike = (url, init) => undiciFetch(url, init) as any;

export function createGhlClient(opts: GhlClientOptions): GhlClient {
  if (!opts.pit) throw new Error('createGhlClient: `pit` is required');
  if (!opts.locationId) throw new Error('createGhlClient: `locationId` is required');

  const debug = /(^|,)ghl-client(\*|$|,)/.test(process.env.DEBUG ?? '');

  const rate = opts.rate ?? { perSecond: 10, burst: 100 };
  const rt: RequestRuntime = {
    pit: opts.pit,
    baseUrl: opts.baseUrl ?? API_BASE,
    apiVersion: opts.apiVersion ?? API_VERSION,
    fetchImpl: opts.fetch ?? defaultFetch,
    bucket: new TokenBucket(rate.perSecond, rate.burst),
    maxRetries: opts.maxRetries ?? 3,
    baseBackoffMs: opts.baseBackoffMs ?? 250,
    debug,
  };

  const ctx = { rt, locationId: opts.locationId };
  const cache = new PipelineCache(rt, opts.locationId);
  const oppCtx = { rt, locationId: opts.locationId, cache };

  const detect =
    opts.detectSchemaDrift ?? (process.env.NODE_ENV !== 'production');
  if (detect) {
    // Fire-and-forget; never block construction or throw on failure.
    void runSchemaDriftCheck(rt, opts.locationId).catch((err) => {
      process.stderr.write(
        `[ghl-client] schema-drift check failed (non-fatal): ${(err as Error).message}\n`,
      );
    });
  }

  return {
    upsertContact: (input) => upsertContact(ctx, input),
    findContactByEmail: (email) => findContactByEmail(ctx, email),
    findContactByPhone: (phone) => findContactByPhone(ctx, phone),
    updateContact: (id, input) => updateContact(ctx, id, input),
    addTags: (id, tags) => addTags(ctx, id, tags),
    removeTags: (id, tags) => removeTags(ctx, id, tags),
    setCustomFields: (id, values) => setCustomFields(ctx, id, values),
    createOpportunity: (input) => createOpportunity(oppCtx, input),
    moveOpportunity: (id, input) => moveOpportunity(oppCtx, id, input),
  };
}

async function runSchemaDriftCheck(rt: RequestRuntime, locationId: string): Promise<void> {
  const { request } = await import('./request.js');
  const warn = (msg: string) =>
    process.stderr.write(`[ghl-client] schema-drift WARNING: ${msg}\n`);

  // Custom fields
  try {
    const fieldsRes = await request<any>(rt, `/locations/${locationId}/customFields`, {
      query: { model: 'contact' },
      noRetry: true,
    });
    const live = (fieldsRes.body?.customFields as any[]) ?? [];
    const liveIds = new Set(live.map((f) => String(f.id)));
    for (const [key, expectedId] of Object.entries(CUSTOM_FIELD_IDS) as [CustomFieldKey, string][]) {
      if (!liveIds.has(expectedId)) {
        warn(`custom field '${key}' (id=${expectedId}) missing from live location ${locationId}`);
      }
    }
  } catch (err) {
    warn(`unable to list custom fields: ${(err as Error).message}`);
  }

  // Tags
  try {
    const tagsRes = await request<any>(rt, `/locations/${locationId}/tags`, { noRetry: true });
    const live = (tagsRes.body?.tags as any[]) ?? [];
    const liveNames = new Set(live.map((t) => String(t.name).toLowerCase()));
    for (const t of TAGS) {
      if (!liveNames.has(t.toLowerCase())) {
        warn(`tag '${t}' missing from live location ${locationId}`);
      }
    }
  } catch (err) {
    warn(`unable to list tags: ${(err as Error).message}`);
  }

  // Pipelines (id check; full stage check happens lazily on first use).
  try {
    const pipesRes = await request<any>(rt, '/opportunities/pipelines', {
      query: { locationId },
      noRetry: true,
    });
    const live = (pipesRes.body?.pipelines as any[]) ?? [];
    const liveIds = new Set(live.map((p) => String(p.id)));
    for (const [key, id] of Object.entries(PIPELINE_IDS) as [PipelineKey, string][]) {
      if (!liveIds.has(id)) {
        warn(`pipeline '${key}' (id=${id}) missing from live location ${locationId}`);
      }
    }
  } catch (err) {
    warn(`unable to list pipelines: ${(err as Error).message}`);
  }
}

export type {
  Contact,
  CreateOpportunityInput,
  CustomFieldKey,
  CustomFieldValues,
  MoveOpportunityInput,
  OpportunityResult,
  PipelineKey,
  PipelineStage,
  Tag,
  UpdateContactInput,
  UpsertContactInput,
  UpsertContactResult,
};
