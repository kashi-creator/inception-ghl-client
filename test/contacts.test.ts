import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGhlClient } from '../src/client.js';
import { GhlClientError } from '../src/errors.js';
import { makeMockFetch, TEST_LOCATION_ID, TEST_PIT, type MockHandler } from './_mock.js';

function client(handlers: MockHandler[]) {
  const m = makeMockFetch(handlers);
  const c = createGhlClient({
    pit: TEST_PIT,
    locationId: TEST_LOCATION_ID,
    fetch: m.fetch,
    rate: { perSecond: 1000, burst: 1000 },
    detectSchemaDrift: false,
  });
  return { c, m };
}

const CONTACT_ID = 'contact_abc123';

describe('upsertContact', () => {
  it('requires email or phone', async () => {
    const { c } = client([]);
    await assert.rejects(() => c.upsertContact({} as any), /email.*phone.*required/i);
  });

  it('creates a new contact when find returns 404', async () => {
    const { c, m } = client([
      {
        match: (call) => call.url.includes('/contacts/search/duplicate'),
        respond: () => ({ status: 404, body: { message: 'not found' } }),
      },
      {
        match: (call) => call.method === 'POST' && call.url.endsWith('/contacts/upsert'),
        respond: (call) => {
          assert.equal(call.body.locationId, TEST_LOCATION_ID);
          assert.equal(call.body.email, 'new@example.com');
          assert.deepEqual(call.body.tags, ['src:website-form']);
          // companyName must be at top level (standard field), NOT in customFields
          assert.equal(call.body.companyName, 'Acme MSP');
          assert.equal(call.body.customFields, undefined);
          return {
            status: 200,
            body: { new: true, contact: { id: CONTACT_ID, email: 'new@example.com' } },
          };
        },
      },
    ]);
    const result = await c.upsertContact({
      email: 'new@example.com',
      firstName: 'Jane',
      lastName: 'Doe',
      companyName: 'Acme MSP',
      source: 'src:website-form',
    });
    assert.deepEqual(result, { contactId: CONTACT_ID, created: true });
  });

  it('returns created=false when GHL says new=false', async () => {
    const { c } = client([
      { match: (call) => call.url.includes('/contacts/search/duplicate'), respond: () => ({ status: 404 }) },
      {
        match: (call) => call.url.endsWith('/contacts/upsert'),
        respond: () => ({ status: 200, body: { new: false, contact: { id: CONTACT_ID } } }),
      },
    ]);
    const r = await c.upsertContact({ email: 'x@y.com' });
    assert.equal(r.created, false);
  });

  it('DNC short-circuit: existing contact with compliance:dnc tag is not mutated', async () => {
    const handlers: MockHandler[] = [
      {
        match: (call) => call.url.includes('/contacts/search/duplicate'),
        respond: () => ({
          status: 200,
          body: { contact: { id: CONTACT_ID, email: 'dnc@example.com', tags: ['compliance:dnc'] } },
        }),
      },
      // If upsert is reached, fail loudly.
      {
        match: (call) => call.url.endsWith('/contacts/upsert'),
        respond: () => {
          throw new Error('upsert called on DNC contact');
        },
      },
    ];
    const { c, m } = client(handlers);
    const r = await c.upsertContact({
      email: 'dnc@example.com',
      source: 'src:website-form',
    });
    assert.deepEqual(r, { contactId: CONTACT_ID, created: false });
    // Only the search call — no upsert.
    const upsertCalls = m.calls.filter((x) => x.url.endsWith('/contacts/upsert'));
    assert.equal(upsertCalls.length, 0);
  });
});

describe('addTags / removeTags', () => {
  const fetchContactReturning = (tags: string[]): MockHandler => ({
    match: (call) => call.method === 'GET' && call.url.includes(`/contacts/${CONTACT_ID}`),
    respond: () => ({ status: 200, body: { contact: { id: CONTACT_ID, tags } } }),
  });

  it('addTags is a no-op for DNC contacts', async () => {
    const { c, m } = client([fetchContactReturning(['compliance:dnc'])]);
    await c.addTags(CONTACT_ID, ['stage:disco-booked']);
    const writes = m.calls.filter(
      (x) => x.method === 'POST' && x.url.includes(`/contacts/${CONTACT_ID}/tags`),
    );
    assert.equal(writes.length, 0);
  });

  it('addTags writes when contact is not on DNC', async () => {
    const { c, m } = client([
      fetchContactReturning(['stage:lead']),
      {
        match: (call) =>
          call.method === 'POST' && call.url.includes(`/contacts/${CONTACT_ID}/tags`),
        respond: (call) => {
          assert.deepEqual(call.body.tags, ['engagement:hot']);
          return { status: 200, body: { tags: ['stage:lead', 'engagement:hot'] } };
        },
      },
    ]);
    await c.addTags(CONTACT_ID, ['engagement:hot']);
    const writes = m.calls.filter(
      (x) => x.method === 'POST' && x.url.includes(`/contacts/${CONTACT_ID}/tags`),
    );
    assert.equal(writes.length, 1);
  });

  it('removeTags is NOT short-circuited (allows DNC re-opt-in)', async () => {
    const { c, m } = client([
      {
        match: (call) =>
          call.method === 'DELETE' && call.url.includes(`/contacts/${CONTACT_ID}/tags`),
        respond: (call) => {
          assert.deepEqual(call.body.tags, ['compliance:dnc']);
          return { status: 200, body: {} };
        },
      },
    ]);
    await c.removeTags(CONTACT_ID, ['compliance:dnc']);
    assert.equal(m.calls.length, 1);
  });
});

describe('setCustomFields', () => {
  it('translates field names → field IDs and routes through PUT /contacts/{id}', async () => {
    const { c, m } = client([
      {
        match: (call) => call.method === 'GET' && call.url.includes(`/contacts/${CONTACT_ID}`),
        respond: () => ({ status: 200, body: { contact: { id: CONTACT_ID, tags: [] } } }),
      },
      {
        match: (call) => call.method === 'PUT' && call.url.includes(`/contacts/${CONTACT_ID}`),
        respond: (call) => {
          const wire = call.body.customFields as any[];
          const map = Object.fromEntries(wire.map((w) => [w.key, w]));
          assert.equal(map.vertical?.id, '2PvVC82Z2zCscfwBabiV');
          assert.equal(map.tier?.id, 'G53GbBRwUcqNNnWS6aeH');
          assert.equal(map.monthly_volume_target?.value, 1000);
          // Standard field must NOT have leaked into customFields.
          assert.equal(map.company_name, undefined);
          return { status: 200, body: { contact: { id: CONTACT_ID } } };
        },
      },
    ]);
    await c.setCustomFields(CONTACT_ID, {
      vertical: 'MSP',
      tier: 'Starter',
      monthly_volume_target: 1000,
    });
  });

  it('rejects an unknown field name at runtime (defense-in-depth vs TS bypass)', async () => {
    const { c } = client([]);
    await assert.rejects(
      () => c.setCustomFields(CONTACT_ID, { company_name: 'Acme' } as any),
      /Unknown custom field key/,
    );
  });

  it('is a no-op for DNC contacts', async () => {
    const { c, m } = client([
      {
        match: (call) => call.method === 'GET' && call.url.includes(`/contacts/${CONTACT_ID}`),
        respond: () => ({
          status: 200,
          body: { contact: { id: CONTACT_ID, tags: ['compliance:dnc'] } },
        }),
      },
    ]);
    await c.setCustomFields(CONTACT_ID, { vertical: 'MSP' });
    const writes = m.calls.filter((x) => x.method === 'PUT');
    assert.equal(writes.length, 0);
  });
});

describe('updateContact', () => {
  it('routes companyName via standard field (PUT /contacts/{id})', async () => {
    const { c, m } = client([
      {
        match: (call) => call.method === 'GET' && call.url.includes(`/contacts/${CONTACT_ID}`),
        respond: () => ({ status: 200, body: { contact: { id: CONTACT_ID, tags: [] } } }),
      },
      {
        match: (call) => call.method === 'PUT' && call.url.includes(`/contacts/${CONTACT_ID}`),
        respond: (call) => {
          assert.equal(call.body.companyName, 'New Co');
          assert.equal(call.body.customFields, undefined);
          return { status: 200, body: { contact: { id: CONTACT_ID } } };
        },
      },
    ]);
    await c.updateContact(CONTACT_ID, { companyName: 'New Co' });
    const puts = m.calls.filter((x) => x.method === 'PUT');
    assert.equal(puts.length, 1);
  });

  it('throws GhlClientError on a 4xx (not retried, surfaced loudly)', async () => {
    const { c } = client([
      {
        match: (call) => call.method === 'GET' && call.url.includes(`/contacts/${CONTACT_ID}`),
        respond: () => ({ status: 200, body: { contact: { id: CONTACT_ID, tags: [] } } }),
      },
      {
        match: (call) => call.method === 'PUT' && call.url.includes(`/contacts/${CONTACT_ID}`),
        respond: () => ({ status: 400, body: { message: 'invalid' } }),
      },
    ]);
    await assert.rejects(
      () => c.updateContact(CONTACT_ID, { firstName: 'X' }),
      (err) => err instanceof GhlClientError && err.status === 400,
    );
  });
});

describe('findContactByEmail', () => {
  it('returns null on 404', async () => {
    const { c } = client([
      { match: () => true, respond: () => ({ status: 404, body: { message: 'nope' } }) },
    ]);
    const r = await c.findContactByEmail('missing@example.com');
    assert.equal(r, null);
  });

  it('returns the contact when found', async () => {
    const { c } = client([
      {
        match: () => true,
        respond: () => ({
          status: 200,
          body: { contact: { id: CONTACT_ID, email: 'x@y.com', tags: ['stage:lead'] } },
        }),
      },
    ]);
    const r = await c.findContactByEmail('x@y.com');
    assert.equal(r?.id, CONTACT_ID);
    assert.deepEqual(r?.tags, ['stage:lead']);
  });
});
