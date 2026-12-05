// Shared types + pure helpers for the live Langfuse explorer.
// No 'use client' and no server-only imports: used by the route handlers (via
// src/lib/langfuse-server.ts) and by the client components alike.

export type LfObservationType =
  | 'AGENT'
  | 'TOOL'
  | 'SPAN'
  | 'GENERATION'
  | 'EVENT'
  | 'CHAIN'
  | 'RETRIEVER'
  | 'EVALUATOR'
  | 'EMBEDDING'
  | 'GUARDRAIL';

export type LfLevel = 'DEBUG' | 'DEFAULT' | 'WARNING' | 'ERROR';

/** One Langfuse observation, normalized by /api/langfuse/observations. */
export interface LfObservation {
  id: string;
  traceId: string;
  /** Parent id as sent by Langfuse (may point to a span that was never exported). */
  parentObservationId: string | null;
  type: LfObservationType | string;
  name: string;
  startTime: string;
  endTime: string | null;
  latencyMs: number | null;
  level: LfLevel | string;
  statusMessage: string | null;
  sessionId: string | null;
  isRootObservation: boolean;
  model: string | null;
  modelParameters: Record<string, unknown> | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCost: number | null;
  outputCost: number | null;
  totalCost: number | null;
  /** Pretty-printed JSON (or raw string), truncated to IO_MAX_CHARS. */
  input: string | null;
  output: string | null;
  inputTruncated: boolean;
  outputTruncated: boolean;
  metadata: Record<string, unknown> | null;
  /** Nearest AGENT ancestor (or self) name, e.g. "state_TX", "supervisor", "forecast". */
  agent: string | null;
  /** Deep link to the observation in Langfuse (null if project id unknown). */
  url: string | null;
}

export interface LfObservationsResponse {
  observations: LfObservation[];
  traceIds: string[];
  sessionId: string | null;
  sessionUrl: string | null;
  projectId: string | null;
  truncated: boolean;
  fetchedAt: string;
}

export type LfSessionKind = 'run' | 'test' | 'none';

export interface LfSession {
  /** Empty string for observations without session. */
  sessionId: string;
  kind: LfSessionKind;
  firstTime: string;
  lastTime: string;
  nObservations: number;
  nTraces: number;
  traceIds: string[];
  nGenerations: number;
  nTools: number;
  totalCost: number;
  inputTokens: number;
  outputTokens: number;
  agents: string[];
  rootNames: string[];
  models: string[];
  errors: number;
  url: string | null;
}

export interface LfSessionsResponse {
  sessions: LfSession[];
  from: string;
  to: string;
  truncated: boolean;
  fetchedAt: string;
}

export interface LfScore {
  id: string;
  name: string;
  value: number | string | boolean | null;
  dataType: string;
  timestamp: string;
  source: string | null;
  comment: string | null;
  traceId: string | null;
  observationId: string | null;
  sessionId: string | null;
}

export interface LfScoresResponse {
  scores: LfScore[];
  traceIds: string[];
  fetchedAt: string;
}

export type LfMetricsDimension = 'name' | 'type' | 'model';

export interface LfMetricRow {
  key: string | null;
  count: number;
  totalCost: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  p95LatencyMs: number | null;
  avgLatencyMs: number | null;
}

export interface LfMetricsResponse {
  dimension: LfMetricsDimension;
  rows: LfMetricRow[];
  totals: LfMetricRow | null;
  fetchedAt: string;
}

export interface LfProjectResponse {
  projectId: string;
  name: string;
  baseUrl: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export const IO_MAX_CHARS = 2048;

/** Test / harness sessions (shown but flagged). */
export function sessionKind(sessionId: string | null | undefined): LfSessionKind {
  if (!sessionId) return 'none';
  if (/^(harness|test|demo|dev|smoke|tmp)[-_]/i.test(sessionId) || /harness|pytest/i.test(sessionId)) return 'test';
  return 'run';
}

/** Tools: TOOL observations, plus `tool.*` / `action.*` spans emitted by the backend. */
export function isToolObservation(o: Pick<LfObservation, 'type' | 'name'>): boolean {
  return o.type === 'TOOL' || /^(tool|action)\./.test(o.name);
}

export function isGeneration(o: Pick<LfObservation, 'type' | 'name'>): boolean {
  return o.type === 'GENERATION' || /^mistral\./.test(o.name);
}

export function isErrorObservation(o: Pick<LfObservation, 'level'>): boolean {
  return o.level === 'ERROR';
}

/**
 * Langfuse agent span name -> app agent id used by AgentBadge / agentColor
 * ("state_TX" -> "state_agent_TX", "forecast" -> "forecast_chain").
 */
export function appAgentId(name: string | null | undefined): string | null {
  if (!name) return null;
  const st = /^state(?:_agent)?_([A-Z]{2})$/.exec(name);
  if (st) return `state_agent_${st[1]}`;
  if (name === 'forecast' || name === 'forecast_chain' || name === 'forecast_pipeline') return 'forecast_chain';
  return name;
}

/**
 * Agent of each observation: nearest AGENT ancestor (or self). Root spans named like a known
 * agent (e.g. "forecast") count as their own agent.
 */
export function assignAgents<T extends Pick<LfObservation, 'id' | 'parentObservationId' | 'type' | 'name'>>(
  obs: T[],
): Map<string, string | null> {
  const byId = new Map(obs.map((o) => [o.id, o]));
  const memo = new Map<string, string | null>();
  const resolve = (o: T, depth: number): string | null => {
    if (memo.has(o.id)) return memo.get(o.id) ?? null;
    let agent: string | null = null;
    if (o.type === 'AGENT') agent = o.name;
    else {
      const parent = o.parentObservationId ? byId.get(o.parentObservationId) : undefined;
      if (parent && depth < 64) agent = resolve(parent, depth + 1);
      else if (/^(forecast|supervisor|state_[A-Z]{2})$/.test(o.name)) agent = o.name;
    }
    memo.set(o.id, agent);
    return agent;
  };
  for (const o of obs) resolve(o, 0);
  return memo;
}

/** Deep links (base URL + project id). */
export function traceUrl(base: string, projectId: string, traceId: string, observationId?: string): string {
  const u = `${base}/project/${projectId}/traces/${encodeURIComponent(traceId)}`;
  return observationId ? `${u}?observation=${encodeURIComponent(observationId)}` : u;
}

export function sessionUrl(base: string, projectId: string, sessionId: string): string {
  return `${base}/project/${projectId}/sessions/${encodeURIComponent(sessionId)}`;
}
