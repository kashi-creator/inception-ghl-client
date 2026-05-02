import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOM_FIELD_IDS,
  PIPELINE_IDS,
  PIPELINE_STAGES,
  TAGS,
  encodeCustomFields,
} from '../src/schema.js';

describe('schema (SoT §5 source of truth)', () => {
  it('locks the 9 custom field IDs', () => {
    assert.deepEqual(CUSTOM_FIELD_IDS, {
      vertical: '2PvVC82Z2zCscfwBabiV',
      monthly_volume_target: '1Fy2glO1vMD6yhhFp21R',
      tier: 'G53GbBRwUcqNNnWS6aeH',
      pilot_started_at: 'YjWBLFblCg6YqVJb3RwX',
      first_active_campaign_at: 'Ui3jojpmbqGUvqXWXYa9',
      mrr: 'N44ZpN59bBlY1gg7IneZ',
      lifetime_revenue: 'a4OcknBhup9jACCyf3FB',
      disco_call_recording_url: 'wGxGlRSBIyjyVTacHhy8',
      onboarding_completed: 'spffxzTlajeasn5GCdGq',
    });
  });

  it('does NOT include company_name as a custom field (SoT §10)', () => {
    assert.equal((CUSTOM_FIELD_IDS as any).company_name, undefined);
  });

  it('locks pipeline IDs', () => {
    assert.equal(PIPELINE_IDS.sales, 'oGr9OSkkN9sn8rICJ9C7');
    assert.equal(PIPELINE_IDS['active-client'], 'rE4DgD1fd5TKmisHdRcz');
  });

  it('locks the per-pipeline stage names + order', () => {
    assert.deepEqual(PIPELINE_STAGES.sales, [
      'Lead',
      'Disco Booked',
      'Disco Completed',
      'Pitched',
      'Won',
      'Lost',
    ]);
    assert.deepEqual(PIPELINE_STAGES['active-client'], [
      'Onboarding',
      'First Campaign',
      'Steady State',
      'At Risk',
      'Renewed',
      'Churned',
    ]);
  });

  it('locks all 29 tag names', () => {
    assert.equal(TAGS.length, 29, 'expected 29 tags per SoT §5');
    const expected = [
      'src:website-form', 'src:calendly', 'src:checkout', 'src:onboarding', 'src:referral', 'src:cold-outbound',
      'vertical:msp', 'vertical:functional-med', 'vertical:property-maint', 'vertical:dental', 'vertical:life-insurance', 'vertical:mortgage',
      'stage:lead', 'stage:disco-booked', 'stage:disco-completed', 'stage:pitched', 'stage:active-client', 'stage:churned', 'stage:reactivated', 'stage:lost',
      'tier:starter', 'tier:accelerator', 'tier:growth', 'tier:enterprise',
      'engagement:hot', 'engagement:warm', 'engagement:cold', 'engagement:dead',
      'compliance:dnc',
    ];
    assert.deepEqual([...TAGS], expected);
  });
});

describe('encodeCustomFields', () => {
  it('routes each value through the correct field ID', () => {
    const wire = encodeCustomFields({
      vertical: 'MSP',
      tier: 'Starter',
      monthly_volume_target: 1000,
    });
    const byKey = Object.fromEntries(wire.map((w) => [w.key, w]));
    assert.equal(byKey.vertical?.id, '2PvVC82Z2zCscfwBabiV');
    assert.equal(byKey.tier?.id, 'G53GbBRwUcqNNnWS6aeH');
    assert.equal(byKey.monthly_volume_target?.id, '1Fy2glO1vMD6yhhFp21R');
    assert.equal(byKey.monthly_volume_target?.value, 1000);
  });

  it('maps onboarding_completed boolean correctly', () => {
    const wire = encodeCustomFields({ onboarding_completed: true });
    assert.equal(wire[0]?.value, true);
    assert.equal(wire[0]?.field_value, true);
  });

  it('rejects wrong-typed values', () => {
    assert.throws(() => encodeCustomFields({ mrr: 'not-a-number' as any }), /finite number/);
    assert.throws(() => encodeCustomFields({ vertical: 42 as any }), /string/);
  });
});
