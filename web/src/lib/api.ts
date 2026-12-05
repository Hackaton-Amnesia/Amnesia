// Typed client for the Amnesia HTTP API (AGENTS.md §5.4 + proposed extension).
// Mock mode (in-memory, see mock.ts) when NEXT_PUBLIC_API_URL is unset or NEXT_PUBLIC_MOCK=1.
// Real mode: raw JSON is mapped to front types by adapters.ts; the extension routes the backend
// does not serve yet are derived client-side from GET /runs/{id}.

import {
  adaptAction,
  adaptForecast,
  adaptRun,
  deriveAgentCalls,
  deriveDeptItems,
  deriveFlowGraph,
  deriveStoreSummary,
  deriveTraceGraph,
  frenchDetail,
  toApiHorizon,
  type ApiAction,
  type ApiForecast,
  type ApiRun,
  type ApiRunSummary,
} from './adapters';
import { mockApi, MockHttpError } from './mock';
import type {
  Action,
  AgentCall,
  AgentModel,
  CreateRunRequest,
  CreateRunResponse,
  Decision,
  DeptItems,
  FlowGraph,
  ForecastHorizon,
  ForecastResponse,
  Run,
  RunSummary,
  StateId,
  StoreSummary,
  TraceGraph,
} from './types';

// NEXT_PUBLIC_* are inlined at build time: keep the literal `process.env.X` form.
const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '');
export const IS_MOCK = !API_URL || process.env.NEXT_PUBLIC_MOCK === '1';

/** POST /runs/{id}/agents/{agent}/rerun exists in mock mode only (not on the backend yet). */
export const RERUN_AVAILABLE = IS_MOCK;
export const RERUN_UNAVAILABLE_MESSAGE = 'Relance pas encore disponible côté API';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init?.headers },
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'API injoignable');
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { detail?: unknown };
      if (body.detail) detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, frenchDetail(res.status, detail) || `Erreur ${res.status}`);
  }
  return (await res.json()) as T;
}

/** Normalizes mock errors into ApiError so callers handle one error type. */
async function mock<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof MockHttpError) throw new ApiError(e.status, e.message);
    throw e;
  }
}

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const enc = encodeURIComponent;

const fetchApiRun = (runId: string) => request<ApiRun>(`/runs/${enc(runId)}`);
const fetchRun = async (runId: string) => adaptRun(await fetchApiRun(runId));

// --- AGENTS.md §5.4 ---

/** POST /runs */
export function createRun(body: CreateRunRequest): Promise<CreateRunResponse> {
  return IS_MOCK ? mock(() => mockApi.createRun(body)) : request('/runs', json(body));
}

/** GET /runs/{run_id} */
export function getRun(runId: string): Promise<Run> {
  return IS_MOCK ? mock(() => mockApi.getRun(runId)) : fetchRun(runId);
}

/** GET /runs — real API only (mock: empty list). Newest first. */
export async function listRuns(): Promise<RunSummary[]> {
  if (IS_MOCK) return [];
  return request<ApiRunSummary[]>('/runs');
}

/**
 * Default run of the UI. Mock: latest created run, any status. Real API: newest run from
 * GET /runs (so a run launched elsewhere, still awaiting a human, is what everyone sees),
 * falling back to GET /runs/latest (last finished run, always `demo` at startup).
 */
export async function getLatestRun(): Promise<Run> {
  if (IS_MOCK) return mock(() => mockApi.getLatestRun());
  try {
    const newest = (await listRuns()).find((r) => r.status !== 'failed');
    if (newest) return await fetchRun(newest.run_id);
  } catch {
    /* fall back to /runs/latest */
  }
  return adaptRun(await request<ApiRun>('/runs/latest'));
}

/** GET /runs/{run_id}/forecast?series_id=&horizon= */
export function getForecast(
  runId: string,
  seriesId: string,
  horizon: ForecastHorizon = 28,
): Promise<ForecastResponse> {
  return IS_MOCK
    ? mock(() => mockApi.getForecast(runId, seriesId, horizon))
    : request<ApiForecast>(
        `/runs/${enc(runId)}/forecast${qs({ series_id: seriesId, horizon: toApiHorizon(horizon) })}`,
      ).then(adaptForecast);
}

/** POST /actions/{action_id}/decision */
export function postDecision(actionId: string, decision: Decision): Promise<Action> {
  return IS_MOCK
    ? mock(() => mockApi.postDecision(actionId, decision))
    : request<ApiAction>(`/actions/${enc(actionId)}/decision`, json(decision)).then((a) => adaptAction(a));
}

// --- Proposed API extension (not yet in AGENTS.md §5.4) ---
// Not served by the backend yet: in real mode, derived from GET /runs/{id} (see adapters.ts).

export interface FlowGraphFilters {
  state?: StateId;
  dept_id?: string;
}

/** GET /runs/{id}/graph?state=&dept_id= */
export function getFlowGraph(runId: string, filters: FlowGraphFilters = {}): Promise<FlowGraph> {
  return IS_MOCK
    ? mock(() => mockApi.getFlowGraph(runId, filters))
    : fetchRun(runId).then((run) => deriveFlowGraph(run, filters));
}

/** GET /runs/{id}/stores/{store_id}?dept_id= */
export function getStoreSummary(runId: string, storeId: string, deptId?: string): Promise<StoreSummary> {
  return IS_MOCK
    ? mock(() => mockApi.getStoreSummary(runId, storeId, { dept_id: deptId }))
    : fetchRun(runId).then((run) => deriveStoreSummary(run, storeId, deptId));
}

/** GET /runs/{id}/stores/{store_id}/depts/{dept_id} */
export function getDeptItems(runId: string, storeId: string, deptId: string): Promise<DeptItems> {
  return IS_MOCK
    ? mock(() => mockApi.getDeptItems(runId, storeId, deptId))
    : fetchRun(runId).then((run) => deriveDeptItems(run, storeId, deptId));
}

/** GET /runs/{id}/agents */
export function getAgentCalls(runId: string): Promise<AgentCall[]> {
  return IS_MOCK ? mock(() => mockApi.getAgentCalls(runId)) : fetchApiRun(runId).then(deriveAgentCalls);
}

/** POST /runs/{id}/agents/{agent}/rerun {model} */
export function rerunAgent(runId: string, agent: string, model: AgentModel): Promise<AgentCall> {
  return IS_MOCK
    ? mock(() => mockApi.rerunAgent(runId, agent, model))
    : Promise.reject(new ApiError(501, RERUN_UNAVAILABLE_MESSAGE));
}

/** GET /runs/{id}/trace-graph */
export function getTraceGraph(runId: string): Promise<TraceGraph> {
  return IS_MOCK ? mock(() => mockApi.getTraceGraph(runId)) : fetchApiRun(runId).then(deriveTraceGraph);
}
