/**
 * Schema constants for the Inception Emails GHL sub-account.
 *
 * Single source of truth on the consumer side. Mirrors
 * `INTEGRATION-SOURCE-OF-TRUTH.md` §5 (commit referenced in the package
 * README). If GHL drifts away from these values, schema-drift detection
 * (see client.ts) will warn at construction time in non-production
 * environments.
 */

export const LOCATION_ID = 'oPTc9Dv3gSsB3uQmYdBd';

export const CUSTOM_FIELD_IDS = {
  vertical: '2PvVC82Z2zCscfwBabiV',
  monthly_volume_target: '1Fy2glO1vMD6yhhFp21R',
  tier: 'G53GbBRwUcqNNnWS6aeH',
  pilot_started_at: 'YjWBLFblCg6YqVJb3RwX',
  first_active_campaign_at: 'Ui3jojpmbqGUvqXWXYa9',
  mrr: 'N44ZpN59bBlY1gg7IneZ',
  lifetime_revenue: 'a4OcknBhup9jACCyf3FB',
  disco_call_recording_url: 'wGxGlRSBIyjyVTacHhy8',
  onboarding_completed: 'spffxzTlajeasn5GCdGq',
} as const;

// company_name is intentionally absent — it's a GHL standard field.
// Custom-field write to a `Company Name` field returns HTTP 400. Use the
// `companyName` parameter on upsertContact/updateContact instead.
export const STANDARD_COMPANY_NAME_KEY = 'companyName' as const;

export const PIPELINE_IDS = {
  sales: 'oGr9OSkkN9sn8rICJ9C7',
  'active-client': 'rE4DgD1fd5TKmisHdRcz',
} as const;

export type PipelineKey = keyof typeof PIPELINE_IDS;

export const PIPELINE_STAGES = {
  sales: ['Lead', 'Disco Booked', 'Disco Completed', 'Pitched', 'Won', 'Lost'],
  'active-client': ['Onboarding', 'First Campaign', 'Steady State', 'At Risk', 'Renewed', 'Churned'],
} as const;

export type SalesStage = (typeof PIPELINE_STAGES)['sales'][number];
export type ActiveClientStage = (typeof PIPELINE_STAGES)['active-client'][number];

export type PipelineStage<P extends PipelineKey> = P extends 'sales'
  ? SalesStage
  : P extends 'active-client'
    ? ActiveClientStage
    : never;

export const TAGS = [
  'src:website-form',
  'src:calendly',
  'src:checkout',
  'src:onboarding',
  'src:referral',
  'src:cold-outbound',
  'vertical:msp',
  'vertical:functional-med',
  'vertical:property-maint',
  'vertical:dental',
  'vertical:life-insurance',
  'vertical:mortgage',
  'stage:lead',
  'stage:disco-booked',
  'stage:disco-completed',
  'stage:pitched',
  'stage:active-client',
  'stage:churned',
  'stage:reactivated',
  'stage:lost',
  'tier:starter',
  'tier:accelerator',
  'tier:growth',
  'tier:enterprise',
  'engagement:hot',
  'engagement:warm',
  'engagement:cold',
  'engagement:dead',
  'compliance:dnc',
] as const;

export type Tag = (typeof TAGS)[number];

export const DNC_TAG: Tag = 'compliance:dnc';

/**
 * Per-field value types. Matches the dataType configured in GHL:
 *   - TEXT      → string
 *   - NUMERICAL → number
 *   - DATE      → ISO 8601 date string (YYYY-MM-DD)
 *   - CHECKBOX  → boolean (mapped to "Yes" on the wire)
 *
 * Each property is optional so callers can update one field at a time.
 */
export interface CustomFieldValues {
  vertical?: string;
  monthly_volume_target?: number;
  tier?: string;
  pilot_started_at?: string;
  first_active_campaign_at?: string;
  mrr?: number;
  lifetime_revenue?: number;
  disco_call_recording_url?: string;
  onboarding_completed?: boolean;
}

export type CustomFieldKey = keyof typeof CUSTOM_FIELD_IDS;

/**
 * Wire type for a custom field on a GHL contact PUT/POST. Some accounts
 * accept `value`, some `field_value`. We send both for safety; GHL ignores
 * the unrecognized one.
 */
export interface WireCustomField {
  id: string;
  key: CustomFieldKey;
  value: string | number | boolean;
  field_value: string | number | boolean;
}

export function encodeCustomFields(values: CustomFieldValues): WireCustomField[] {
  const out: WireCustomField[] = [];
  for (const [key, raw] of Object.entries(values) as [CustomFieldKey, unknown][]) {
    if (raw === undefined) continue;
    const id = CUSTOM_FIELD_IDS[key];
    if (!id) {
      throw new Error(`Unknown custom field key: ${String(key)}`);
    }
    let v: string | number | boolean;
    if (key === 'onboarding_completed') {
      v = raw === true || raw === 'Yes' || raw === 'true';
    } else if (key === 'monthly_volume_target' || key === 'mrr' || key === 'lifetime_revenue') {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        throw new Error(`Custom field ${key} expects a finite number, got ${typeof raw}`);
      }
      v = raw;
    } else {
      if (typeof raw !== 'string') {
        throw new Error(`Custom field ${key} expects a string, got ${typeof raw}`);
      }
      v = raw;
    }
    out.push({ id, key, value: v, field_value: v });
  }
  return out;
}
