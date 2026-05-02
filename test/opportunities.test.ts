import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGhlClient } from '../src/client.js';
import { GhlClientError } from '../src/errors.js';
import { makeMockFetch, TEST_LOCATION_ID, TEST_PIT, type MockHandler } from './_mock.js';

const PIPELINES_RESPONSE = {
  pipelines: [
    {
      id: 'oGr9OSkkN9sn8rICJ9C7',
      name: 'Sales Pipeline',
      stages: [
        { id: 'stage_lead', name: 'Lead' },
        { id: 'stage_disco_booked', name: 'Disco Booked' },
        { id: 'stage_disco_completed', name: 'Disco Completed' },
        { id: 'stage_pitched', name: 'Pitched' },
        { id: 'stage_won', name: 'Won' },
        { id: 'stage_lost', name: 'Lost' },
      ],
    },
    {
      id: 'rE4DgD1fd5TKmisHdRcz',
      name: 'Active Client Pipeline',
      stages: [
        { id: 'stage_onboarding', name: 'Onboarding' },
        { id: 'stage_first_campaign', name: 'First Campaign' },
        { id: 'stage_steady_state', name: 'Steady State' },
        { id: 'stage_at_risk', name: 'At Risk' },
        { id: 'stage_renewed', name: 'Renewed' },
        { id: 'stage_churned', name: 'Churned' },
      ],
    },
  ],
};

function client(handlers: MockHandler[]) {
  const m = makeMockFetch([
    {
      match: (call) => call.url.includes('/opportunities/pipelines'),
      respond: () => ({ status: 200, body: PIPELINES_RESPONSE }),
    },
    ...handlers,
  ]);
  const c = createGhlClient({
    pit: TEST_PIT,
    locationId: TEST_LOCATION_ID,
    fetch: m.fetch,
    rate: { perSecond: 1000, burst: 1000 },
    detectSchemaDrift: false,
  });
  return { c, m };
}

describe('createOpportunity', () => {
  it('resolves stage name → stage ID and posts the right body', async () => {
    const { c, m } = client([
      {
        match: (call) => call.method === 'POST' && call.url.endsWith('/opportunities/'),
        respond: (call) => {
          assert.equal(call.body.pipelineId, 'oGr9OSkkN9sn8rICJ9C7');
          assert.equal(call.body.pipelineStageId, 'stage_disco_booked');
          assert.equal(call.body.contactId, 'c_1');
          assert.equal(call.body.monetaryValue, 5000);
          assert.equal(call.body.name, 'Acme MSP — Starter pilot');
          return { status: 200, body: { opportunity: { id: 'opp_1' } } };
        },
      },
    ]);
    const r = await c.createOpportunity({
      pipeline: 'sales',
      stage: 'Disco Booked',
      contactId: 'c_1',
      name: 'Acme MSP — Starter pilot',
      monetaryValue: 5000,
    });
    assert.equal(r.opportunityId, 'opp_1');
    assert.equal(r.pipelineId, 'oGr9OSkkN9sn8rICJ9C7');

    // Pipelines fetched exactly once (cached).
    const pipelineCalls = m.calls.filter((x) => x.url.includes('/opportunities/pipelines'));
    assert.equal(pipelineCalls.length, 1);
  });

  it('throws a clear error listing valid stages on bad stage name', async () => {
    const { c } = client([]);
    await assert.rejects(
      () => c.createOpportunity({
        pipeline: 'sales',
        // @ts-expect-error — runtime safety test
        stage: 'NotARealStage',
        contactId: 'c_1',
        name: 'x',
      }),
      (err) => {
        assert.ok(err instanceof GhlClientError);
        assert.match(err.message, /NotARealStage/);
        assert.match(err.message, /Lead/);
        assert.match(err.message, /Won/);
        return true;
      },
    );
  });
});

describe('moveOpportunity', () => {
  it('PUTs the new pipelineStageId for the resolved stage', async () => {
    const { c } = client([
      {
        match: (call) => call.method === 'PUT' && call.url.includes('/opportunities/opp_1'),
        respond: (call) => {
          assert.equal(call.body.pipelineId, 'oGr9OSkkN9sn8rICJ9C7');
          assert.equal(call.body.pipelineStageId, 'stage_won');
          return { status: 200, body: {} };
        },
      },
    ]);
    const r = await c.moveOpportunity('opp_1', { pipeline: 'sales', stage: 'Won' });
    assert.equal(r.pipelineStageId, 'stage_won');
  });

  it('refetches pipelines on cache miss (e.g. stage renamed in GHL UI)', async () => {
    let pipelineHits = 0;
    const m = makeMockFetch([
      {
        match: (call) => call.url.includes('/opportunities/pipelines'),
        respond: () => {
          pipelineHits += 1;
          if (pipelineHits === 1) {
            // First call: stage 'Pitched' is missing.
            return {
              status: 200,
              body: {
                pipelines: [
                  {
                    id: 'oGr9OSkkN9sn8rICJ9C7',
                    name: 'Sales Pipeline',
                    stages: [{ id: 'stage_lead', name: 'Lead' }],
                  },
                ],
              },
            };
          }
          // Second call: now present.
          return { status: 200, body: PIPELINES_RESPONSE };
        },
      },
      {
        match: (call) => call.method === 'PUT' && call.url.includes('/opportunities/opp_1'),
        respond: () => ({ status: 200, body: {} }),
      },
    ]);
    const c = createGhlClient({
      pit: TEST_PIT,
      locationId: TEST_LOCATION_ID,
      fetch: m.fetch,
      rate: { perSecond: 1000, burst: 1000 },
      detectSchemaDrift: false,
    });
    await c.moveOpportunity('opp_1', { pipeline: 'sales', stage: 'Pitched' });
    assert.equal(pipelineHits, 2);
  });
});
