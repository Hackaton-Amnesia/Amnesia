// Typed client for the Amnesia HTTP API (AGENTS.md §5.4 + proposed extension).
// Mock mode (in-memory, see mock.ts) when NEXT_PUBLIC_API_URL is unset or NEXT_PUBLIC_MOCK=1.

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
  StateId,
  StoreSummary,
  TraceGraph,
} from './types';

// NEXT_PUBLIC_* are inlined at build time: keep the literal `process.env.X` form.
const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '');
export const IS_MOCK = !API_URL || process.env.NEXT_PUBLIC_MOCK === '1';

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
    throw new ApiError(res.status, detail || `Erreur ${res.status}`);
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

// --- AGENTS.md §5.4 ---

/** POST /runs */
export function createRun(body: CreateRunRequest): Promise<CreateRunResponse> {
  return IS_MOCK ? mock(() => mockApi.createRun(body)) : request('/runs', json(body));
}

/** GET /runs/{run_id} */
export function getRun(runId: string): Promise<Run> {
  return IS_MOCK ? mock(() => mockApi.getRun(runId)) : request(`/runs/${enc(runId)}`);
}

/** GET /runs/latest — last finished run (demo plan B). Mock: latest created run, any status. */
export function getLatestRun(): Promise<Run> {
  return IS_MOCK ? mock(() => mockApi.getLatestRun()) : request('/runs/latest');
}

/** GET /runs/{run_id}/forecast?series_id=&horizon= */
export function getForecast(
  runId: string,
  seriesId: string,
  horizon: ForecastHorizon = 28,
): Promise<ForecastResponse> {
  return IS_MOCK
    ? mock(() => mockApi.getForecast(runId, seriesId, horizon))
    : request(`/runs/${enc(runId)}/forecast${qs({ series_id: seriesId, horizon })}`);
}

/** POST /actions/{action_id}/decision */
export function postDecision(actionId: string, decision: Decision): Promise<Action> {
  return IS_MOCK
    ? mock(() => mockApi.postDecision(actionId, decision))
    : request(`/actions/${enc(actionId)}/decision`, json(decision));
}

// --- Proposed API extension (not yet in AGENTS.md §5.4) ---

export interface FlowGraphFilters {
  state?: StateId;
  dept_id?: string;
}

/** GET /runs/{id}/graph?state=&dept_id= */
export function getFlowGraph(runId: string, filters: FlowGraphFilters = {}): Promise<FlowGraph> {
  return IS_MOCK
    ? mock(() => mockApi.getFlowGraph(runId, filters))
    : request(`/runs/${enc(runId)}/graph${qs({ state: filters.state, dept_id: filters.dept_id })}`);
}

/** GET /runs/{id}/stores/{store_id}?dept_id= */
export function getStoreSummary(runId: string, storeId: string, deptId?: string): Promise<StoreSummary> {
  return IS_MOCK
    ? mock(() => mockApi.getStoreSummary(runId, storeId, { dept_id: deptId }))
    : request(`/runs/${enc(runId)}/stores/${enc(storeId)}${qs({ dept_id: deptId })}`);
}

/** GET /runs/{id}/stores/{store_id}/depts/{dept_id} */
export function getDeptItems(runId: string, storeId: string, deptId: string): Promise<DeptItems> {
  return IS_MOCK
    ? mock(() => mockApi.getDeptItems(runId, storeId, deptId))
    : request(`/runs/${enc(runId)}/stores/${enc(storeId)}/depts/${enc(deptId)}`);
}

/** GET /runs/{id}/agents */
export function getAgentCalls(runId: string): Promise<AgentCall[]> {
  return IS_MOCK ? mock(() => mockApi.getAgentCalls(runId)) : request(`/runs/${enc(runId)}/agents`);
}

/** POST /runs/{id}/agents/{agent}/rerun {model} */
export function rerunAgent(runId: string, agent: string, model: AgentModel): Promise<AgentCall> {
  return IS_MOCK
    ? mock(() => mockApi.rerunAgent(runId, agent, model))
    : request(`/runs/${enc(runId)}/agents/${enc(agent)}/rerun`, json({ model }));
}

/** GET /runs/{id}/trace-graph */
export function getTraceGraph(runId: string): Promise<TraceGraph> {
  return IS_MOCK ? mock(() => mockApi.getTraceGraph(runId)) : request(`/runs/${enc(runId)}/trace-graph`);
}
