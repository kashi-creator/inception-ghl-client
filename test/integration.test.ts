import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fetch as undiciFetch } from 'undici';
import { createGhlClient, type GhlClient } from '../src/client.js';

const RUN = process.env.INTEGRATION === '1';
const PIT = process.env.GHL_LOCATION_API_KEY;
const LOCATION = 'oPTc9Dv3gSsB3uQmYdBd';

/**
 * End-to-end against the live Inception Emails GHL sub-account.
 * Creates a uniquely-tagged test contact, exercises every public method,
 * and deletes the contact in `after()` so the live account stays clean.
 *
 * Run with:
 *   GHL_LOCATION_API_KEY=pit-... INTEGRATION=1 npm test
 */
describe('integration (live GHL)', { skip: !RUN }, () => {
  if (!PIT) {
    throw new Error('INTEGRATION=1 set but GHL_LOCATION_API_KEY is missing');
  }

  let client: GhlClient;
  let contactId: string | null = null;
  let opportunityId: string | null = null;
  const email = `phase2-test+${Date.now()}@inception-emails.com`;
  const observed = { rateLimited429: 0 };

  before(() => {
    client = createGhlClient({
      pit: PIT,
      locationId: LOCATION,
      // Production-realistic settings.
      rate: { perSecond: 10, burst: 100 },
      detectSchemaDrift: false,
    });
  });

  after(async () => {
    if (!contactId || !PIT) return;
    // Delete via raw fetch so a bug in the client can't leave the contact alive.
    try {
      const res = await undiciFetch(
        `https://services.leadconnectorhq.com/contacts/${encodeURIComponent(contactId)}`,
        {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${PIT}`,
            Version: '2021-07-28',
            Accept: 'application/json',
          },
        },
      );
      // 200/204 expected; 404 is also fine if it was already gone.
      if (!res.ok && res.status !== 404) {
        process.stderr.write(`[integration] cleanup DELETE returned HTTP ${res.status}\n`);
      }
    } catch (err) {
      process.stderr.write(`[integration] cleanup error: ${(err as Error).message}\n`);
    }
    process.stderr.write(
      `[integration] observed 429s during run: ${observed.rateLimited429}\n`,
    );
  });

  it('upserts a brand-new contact (created=true)', async () => {
    const r = await client.upsertContact({
      email,
      firstName: 'Phase2',
      lastName: 'Test',
      companyName: 'Inception QA Co',
      source: 'src:website-form',
    });
    assert.ok(r.contactId, 'expected contactId');
    contactId = r.contactId;
    assert.equal(r.created, true, 'expected created=true on first upsert');
  });

  it('upsertContact is idempotent (created=false on second call)', async () => {
    const r = await client.upsertContact({ email });
    assert.equal(r.contactId, contactId);
    assert.equal(r.created, false);
  });

  it('finds the contact by email', async () => {
    const c = await client.findContactByEmail(email);
    assert.ok(c);
    assert.equal(c?.id, contactId);
  });

  it('addTags applies stage + engagement tags', async () => {
    assert.ok(contactId);
    await client.addTags(contactId!, ['stage:disco-booked', 'engagement:hot']);
  });

  it('setCustomFields writes vertical, tier, and a numeric volume', async () => {
    assert.ok(contactId);
    await client.setCustomFields(contactId!, {
      vertical: 'MSP',
      tier: 'Starter',
      monthly_volume_target: 1000,
      pilot_started_at: new Date().toISOString().slice(0, 10),
    });
  });

  it('updateContact rewrites firstName via standard fields', async () => {
    assert.ok(contactId);
    await client.updateContact(contactId!, { firstName: 'Phase2-Updated' });
  });

  it('createOpportunity in Sales Pipeline → Disco Booked', async () => {
    assert.ok(contactId);
    const o = await client.createOpportunity({
      pipeline: 'sales',
      stage: 'Disco Booked',
      contactId: contactId!,
      name: `Phase2 QA — ${email}`,
      monetaryValue: 5000,
    });
    assert.ok(o.opportunityId);
    opportunityId = o.opportunityId;
  });

  it('moveOpportunity to Won', async () => {
    assert.ok(opportunityId);
    const r = await client.moveOpportunity(opportunityId!, {
      pipeline: 'sales',
      stage: 'Won',
      status: 'won',
    });
    assert.ok(r.pipelineStageId);
  });

  it('removeTags clears engagement:hot', async () => {
    assert.ok(contactId);
    await client.removeTags(contactId!, ['engagement:hot']);
  });
});
