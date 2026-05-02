import { GhlClientError } from './errors.js';
import { request, type RequestRuntime } from './request.js';
import {
  PIPELINE_IDS,
  PIPELINE_STAGES,
  type PipelineKey,
  type PipelineStage,
} from './schema.js';

export interface CreateOpportunityInput<P extends PipelineKey> {
  pipeline: P;
  stage: PipelineStage<P>;
  contactId: string;
  name: string;
  monetaryValue?: number;
  status?: 'open' | 'won' | 'lost' | 'abandoned';
}

export interface MoveOpportunityInput<P extends PipelineKey> {
  pipeline: P;
  stage: PipelineStage<P>;
  status?: 'open' | 'won' | 'lost' | 'abandoned';
}

export interface OpportunityResult {
  opportunityId: string;
  pipelineId: string;
  pipelineStageId: string;
}

interface CachedPipeline {
  id: string;
  stages: Map<string, string>; // stage name → stage id
}

export class PipelineCache {
  private byKey = new Map<PipelineKey, CachedPipeline>();
  private fetched = false;
  constructor(
    private readonly rt: RequestRuntime,
    private readonly locationId: string,
  ) {}

  /** Fetches pipelines from GHL and indexes them by short key. */
  private async refresh(): Promise<void> {
    const res = await request<any>(this.rt, '/opportunities/pipelines', {
      query: { locationId: this.locationId },
    });
    const pipelines = (res.body && (res.body.pipelines as any[])) ?? [];
    const next = new Map<PipelineKey, CachedPipeline>();
    for (const [key, expectedId] of Object.entries(PIPELINE_IDS) as [PipelineKey, string][]) {
      const match =
        pipelines.find((p: any) => p?.id === expectedId) ??
        pipelines.find((p: any) => normalizePipelineKey(String(p?.name)) === key);
      if (!match) continue;
      const stages = new Map<string, string>();
      for (const s of (match.stages as any[]) ?? []) {
        if (s?.name && s?.id) stages.set(String(s.name), String(s.id));
      }
      next.set(key, { id: String(match.id), stages });
    }
    this.byKey = next;
    this.fetched = true;
  }

  async resolve<P extends PipelineKey>(
    pipelineKey: P,
    stageName: PipelineStage<P>,
  ): Promise<{ pipelineId: string; stageId: string }> {
    if (!this.fetched) await this.refresh();
    let cached = this.byKey.get(pipelineKey);
    let stageId = cached?.stages.get(stageName as string);

    if (!cached || !stageId) {
      // Cache miss — re-fetch in case the stage was renamed in the GHL UI.
      await this.refresh();
      cached = this.byKey.get(pipelineKey);
      stageId = cached?.stages.get(stageName as string);
    }

    if (!cached) {
      throw new GhlClientError({
        message: `Unknown pipeline key '${pipelineKey}'. Expected one of: ${Object.keys(PIPELINE_IDS).join(', ')}.`,
        status: 0,
        endpoint: '/opportunities/pipelines',
        method: 'GET',
      });
    }
    if (!stageId) {
      const valid = (PIPELINE_STAGES[pipelineKey] as readonly string[]).join(', ');
      throw new GhlClientError({
        message: `Unknown stage '${String(stageName)}' for pipeline '${pipelineKey}'. Valid stages: ${valid}.`,
        status: 0,
        endpoint: '/opportunities/pipelines',
        method: 'GET',
      });
    }
    return { pipelineId: cached.id, stageId };
  }

  /** For tests / diagnostics. */
  has(pipelineKey: PipelineKey): boolean {
    return this.byKey.has(pipelineKey);
  }
}

function normalizePipelineKey(name: string): PipelineKey | null {
  const lower = name.toLowerCase();
  if (lower.includes('active client')) return 'active-client';
  if (lower.includes('sales')) return 'sales';
  return null;
}

interface OppCtx {
  rt: RequestRuntime;
  locationId: string;
  cache: PipelineCache;
}

export async function createOpportunity<P extends PipelineKey>(
  ctx: OppCtx,
  input: CreateOpportunityInput<P>,
): Promise<OpportunityResult> {
  const { pipelineId, stageId } = await ctx.cache.resolve(input.pipeline, input.stage);
  const payload: Record<string, unknown> = {
    locationId: ctx.locationId,
    pipelineId,
    pipelineStageId: stageId,
    name: input.name,
    contactId: input.contactId,
    status: input.status ?? 'open',
  };
  if (input.monetaryValue !== undefined) payload.monetaryValue = input.monetaryValue;

  const res = await request<any>(ctx.rt, '/opportunities/', {
    method: 'POST',
    body: payload,
  });
  const opp = res.body?.opportunity ?? res.body;
  if (!opp?.id) {
    throw new GhlClientError({
      message: 'GHL opportunity create response missing id',
      status: res.status,
      endpoint: '/opportunities/',
      method: 'POST',
      requestId: res.requestId,
      body: res.body,
    });
  }
  return { opportunityId: String(opp.id), pipelineId, pipelineStageId: stageId };
}

export async function moveOpportunity<P extends PipelineKey>(
  ctx: OppCtx,
  opportunityId: string,
  input: MoveOpportunityInput<P>,
): Promise<OpportunityResult> {
  const { pipelineId, stageId } = await ctx.cache.resolve(input.pipeline, input.stage);
  const payload: Record<string, unknown> = {
    pipelineId,
    pipelineStageId: stageId,
  };
  if (input.status) payload.status = input.status;

  await request(ctx.rt, `/opportunities/${encodeURIComponent(opportunityId)}`, {
    method: 'PUT',
    body: payload,
  });
  return { opportunityId, pipelineId, pipelineStageId: stageId };
}
