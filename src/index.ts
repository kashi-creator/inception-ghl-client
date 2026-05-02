export { createGhlClient } from './client.js';
export type {
  Contact,
  CreateOpportunityInput,
  CustomFieldKey,
  CustomFieldValues,
  GhlClient,
  GhlClientOptions,
  MoveOpportunityInput,
  OpportunityResult,
  PipelineKey,
  PipelineStage,
  Tag,
  UpdateContactInput,
  UpsertContactInput,
  UpsertContactResult,
} from './client.js';
export { GhlClientError } from './errors.js';
export {
  CUSTOM_FIELD_IDS,
  DNC_TAG,
  LOCATION_ID,
  PIPELINE_IDS,
  PIPELINE_STAGES,
  TAGS,
  type ActiveClientStage,
  type SalesStage,
} from './schema.js';
