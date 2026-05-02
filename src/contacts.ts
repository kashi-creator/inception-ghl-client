import { GhlClientError } from './errors.js';
import { request, type RequestRuntime } from './request.js';
import { isDnc } from './compliance.js';
import {
  encodeCustomFields,
  type CustomFieldValues,
  type Tag,
} from './schema.js';

export interface Contact {
  id: string;
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  companyName?: string;
  tags: string[];
  customFields?: Array<{ id: string; value?: unknown; field_value?: unknown }>;
  [k: string]: unknown;
}

export interface UpsertContactInput {
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  companyName?: string;
  /** Single source tag (e.g. `'src:website-form'`). Applied on create AND when missing on an existing contact. */
  source?: Tag;
}

export interface UpsertContactResult {
  contactId: string;
  created: boolean;
}

export interface UpdateContactInput {
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  companyName?: string;
}

interface CtxBase {
  rt: RequestRuntime;
  locationId: string;
}

function unwrapContact(body: any): Contact | null {
  if (!body) return null;
  const c = body.contact ?? body;
  if (!c || typeof c !== 'object' || !c.id) return null;
  return {
    ...c,
    tags: Array.isArray(c.tags) ? c.tags.map(String) : [],
  } as Contact;
}

async function findDuplicate(
  ctx: CtxBase,
  query: { email?: string; phone?: string },
): Promise<Contact | null> {
  if (!query.email && !query.phone) return null;
  try {
    const res = await request<any>(ctx.rt, '/contacts/search/duplicate', {
      method: 'GET',
      query: { locationId: ctx.locationId, ...query },
    });
    return unwrapContact(res.body);
  } catch (err) {
    if (err instanceof GhlClientError && err.status === 404) return null;
    throw err;
  }
}

export async function findContactByEmail(ctx: CtxBase, email: string): Promise<Contact | null> {
  return findDuplicate(ctx, { email });
}

export async function findContactByPhone(ctx: CtxBase, phone: string): Promise<Contact | null> {
  return findDuplicate(ctx, { phone });
}

export async function getContact(rt: RequestRuntime, contactId: string): Promise<Contact> {
  const res = await request<any>(rt, `/contacts/${encodeURIComponent(contactId)}`);
  const c = unwrapContact(res.body);
  if (!c) {
    throw new GhlClientError({
      message: `GHL contact ${contactId} response missing contact body`,
      status: res.status,
      endpoint: `/contacts/${contactId}`,
      method: 'GET',
      requestId: res.requestId,
      body: res.body,
    });
  }
  return c;
}

export async function upsertContact(
  ctx: CtxBase,
  input: UpsertContactInput,
): Promise<UpsertContactResult> {
  if (!input.email && !input.phone) {
    throw new Error('upsertContact: at least one of `email` or `phone` is required');
  }

  // 1. DNC short-circuit: if contact already exists AND is on DNC, do not mutate.
  const existing =
    (input.email && (await findContactByEmail(ctx, input.email))) ||
    (input.phone && (await findContactByPhone(ctx, input.phone))) ||
    null;

  if (existing && isDnc(existing.tags)) {
    return { contactId: existing.id, created: false };
  }

  // 2. Build payload. companyName is a STANDARD GHL field — never a custom field.
  const payload: Record<string, unknown> = {
    locationId: ctx.locationId,
  };
  if (input.email) payload.email = input.email;
  if (input.phone) payload.phone = input.phone;
  if (input.firstName !== undefined) payload.firstName = input.firstName;
  if (input.lastName !== undefined) payload.lastName = input.lastName;
  if (input.companyName !== undefined) payload.companyName = input.companyName;
  if (input.source) payload.tags = [input.source];

  const res = await request<any>(ctx.rt, '/contacts/upsert', {
    method: 'POST',
    body: payload,
  });
  const contact = unwrapContact(res.body);
  if (!contact) {
    throw new GhlClientError({
      message: 'GHL upsert response missing contact body',
      status: res.status,
      endpoint: '/contacts/upsert',
      method: 'POST',
      requestId: res.requestId,
      body: res.body,
    });
  }
  // GHL returns { new: boolean, contact: {...} } at the top level.
  const created = typeof (res.body as any).new === 'boolean' ? Boolean((res.body as any).new) : !existing;
  return { contactId: contact.id, created };
}

export async function updateContact(
  ctx: CtxBase,
  contactId: string,
  input: UpdateContactInput,
): Promise<void> {
  // DNC short-circuit. Loud failure if the lookup itself fails.
  const current = await getContact(ctx.rt, contactId);
  if (isDnc(current.tags)) return;

  const payload: Record<string, unknown> = {};
  if (input.email !== undefined) payload.email = input.email;
  if (input.phone !== undefined) payload.phone = input.phone;
  if (input.firstName !== undefined) payload.firstName = input.firstName;
  if (input.lastName !== undefined) payload.lastName = input.lastName;
  if (input.companyName !== undefined) payload.companyName = input.companyName;
  if (Object.keys(payload).length === 0) return;

  await request(ctx.rt, `/contacts/${encodeURIComponent(contactId)}`, {
    method: 'PUT',
    body: payload,
  });
}

export async function addTags(
  ctx: CtxBase,
  contactId: string,
  tags: readonly Tag[],
): Promise<void> {
  if (tags.length === 0) return;
  const current = await getContact(ctx.rt, contactId);
  if (isDnc(current.tags)) return;
  await request(ctx.rt, `/contacts/${encodeURIComponent(contactId)}/tags`, {
    method: 'POST',
    body: { tags: [...tags] },
  });
}

/**
 * Removes tags from a contact. Intentionally NOT DNC-short-circuited so
 * `compliance:dnc` itself can be cleared on re-opt-in.
 */
export async function removeTags(
  ctx: CtxBase,
  contactId: string,
  tags: readonly Tag[],
): Promise<void> {
  if (tags.length === 0) return;
  await request(ctx.rt, `/contacts/${encodeURIComponent(contactId)}/tags`, {
    method: 'DELETE',
    body: { tags: [...tags] },
  });
}

export async function setCustomFields(
  ctx: CtxBase,
  contactId: string,
  values: CustomFieldValues,
): Promise<void> {
  // Compile-time guard: encodeCustomFields throws on unknown keys.
  const wire = encodeCustomFields(values);
  if (wire.length === 0) return;

  const current = await getContact(ctx.rt, contactId);
  if (isDnc(current.tags)) return;

  await request(ctx.rt, `/contacts/${encodeURIComponent(contactId)}`, {
    method: 'PUT',
    body: { customFields: wire },
  });
}
