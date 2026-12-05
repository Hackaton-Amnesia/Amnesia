// Typed client for the Amnesia HTTP API (AGENTS.md §5.4 + proposed extension).
// Mock mode (in-memory, see mock.ts) when NEXT_PUBLIC_API_URL is unset or NEXT_PUBLIC_MOCK=1.
// Real mode: raw JSON is mapped to front types by adapters.ts; the extension routes (graph,
// stores, depts, agents, trace-graph) are fetched from the backend first and, on any failure
// (network, 4xx/5xx, unexpected shape), derived client-side from GET /runs/{id}.

import {
  adaptAction,
  adaptAgentCallsView,
  adaptAgentCallView,
  adaptDeptItemsView,
  adaptFlowGraphView,
  adaptStoreSummaryView,
  adaptTraceGraphView,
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
  AgentInstructions,
  AgentMessage,
  AgentMessageResponse,
  RevisionRequest,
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

/**
 * POST /runs/{id}/agents/{agent}/rerun: always tried (mock and real). In real mode the backend
 * answers 501 when its engine cannot re-run (real engine): rerunAgent then throws a
 * NotAvailableError carrying RERUN_UNAVAILABLE_MESSAGE and the table disables the button.
 */
export const RERUN_AVAILABLE = true;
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

// --- API extension (docs/api-graphe.md, served by src/hack/api/views.py) ---
// Real mode: backend route first, adapted by `adapt*View`; on any failure, derived from
// GET /runs/{id} by `derive*` so the page still renders (alerts and flows, no stock).

/** Backend view first; on network error, HTTP error or shape mismatch, the derived fallback. */
async function viewOrDerive<T>(path: string, adapt: (raw: unknown) => T, derive: () => Promise<T>): Promise<T> {
  try {
    return adapt(await request<unknown>(path));
  } catch (e) {
    if (process.env.NODE_ENV !== 'production') console.warn(`[api] ${path} → fallback dérivé`, e);
    return derive();
  }
}

export interface FlowGraphFilters {
  state?: StateId;
  dept_id?: string;
}

/** GET /runs/{id}/graph?state=&dept_id= */
export function getFlowGraph(runId: string, filters: FlowGraphFilters = {}): Promise<FlowGraph> {
  return IS_MOCK
    ? mock(() => mockApi.getFlowGraph(runId, filters))
    : viewOrDerive(`/runs/${enc(runId)}/graph${qs({ state: filters.state, dept_id: filters.dept_id })}`, adaptFlowGraphView, () =>
        fetchRun(runId).then((run) => deriveFlowGraph(run, filters)),
      );
}

/** GET /runs/{id}/stores/{store_id}?dept_id= */
export function getStoreSummary(runId: string, storeId: string, deptId?: string): Promise<StoreSummary> {
  return IS_MOCK
    ? mock(() => mockApi.getStoreSummary(runId, storeId, { dept_id: deptId }))
    : viewOrDerive(
        `/runs/${enc(runId)}/stores/${enc(storeId)}${qs({ dept_id: deptId })}`,
        adaptStoreSummaryView,
        () => fetchRun(runId).then((run) => deriveStoreSummary(run, storeId, deptId)),
      );
}

/** GET /runs/{id}/stores/{store_id}/depts/{dept_id} */
export function getDeptItems(runId: string, storeId: string, deptId: string): Promise<DeptItems> {
  return IS_MOCK
    ? mock(() => mockApi.getDeptItems(runId, storeId, deptId))
    : viewOrDerive(`/runs/${enc(runId)}/stores/${enc(storeId)}/depts/${enc(deptId)}`, adaptDeptItemsView, () =>
        fetchRun(runId).then((run) => deriveDeptItems(run, storeId, deptId)),
      );
}

/** GET /runs/{id}/agents */
export function getAgentCalls(runId: string): Promise<AgentCall[]> {
  return IS_MOCK
    ? mock(() => mockApi.getAgentCalls(runId))
    : viewOrDerive(`/runs/${enc(runId)}/agents`, adaptAgentCallsView, () => fetchApiRun(runId).then(deriveAgentCalls));
}

/** POST /runs/{id}/agents/{agent}/rerun {model} */
export function rerunAgent(runId: string, agent: string, model: AgentModel): Promise<AgentCall> {
  if (IS_MOCK) return mock(() => mockApi.rerunAgent(runId, agent, model));
  return request<unknown>(`/runs/${enc(runId)}/agents/${enc(agent)}/rerun`, json({ model }))
    .then(adaptAgentCallView)
    .catch((e: unknown) => {
      // 404 = unknown agent or route absent, 405/501 = the engine cannot re-run.
      if (e instanceof ApiError && [404, 405, 501].includes(e.status))
        throw new NotAvailableError(RERUN_UNAVAILABLE_MESSAGE);
      throw e;
    });
}

/** GET /runs/{id}/trace-graph */
export function getTraceGraph(runId: string): Promise<TraceGraph> {
  return IS_MOCK
    ? mock(() => mockApi.getTraceGraph(runId))
    : viewOrDerive(`/runs/${enc(runId)}/trace-graph`, adaptTraceGraphView, () => fetchApiRun(runId).then(deriveTraceGraph));
}

// --- Steering: talk to an agent, revise a proposal, standing instructions (issue #5) ---
// Proposed routes, not served by the backend yet. In real mode a 404 / 405 / 501 becomes a
// NotAvailableError so the UI says « pilotage pas encore disponible côté API » instead of crashing.

export const STEERING_UNAVAILABLE_MESSAGE = 'Pilotage pas encore disponible côté API';

/** The backend does not serve this steering route (yet). */
export class NotAvailableError extends ApiError {
  constructor(message: string = STEERING_UNAVAILABLE_MESSAGE) {
    super(501, message);
    this.name = 'NotAvailableError';
  }
}

export function isNotAvailableError(e: unknown): e is NotAvailableError {
  return e instanceof NotAvailableError || (e instanceof Error && e.name === 'NotAvailableError');
}

async function steeringRequest<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await request<T>(path, init);
  } catch (e) {
    if (e instanceof ApiError && [404, 405, 501].includes(e.status)) throw new NotAvailableError();
    throw e;
  }
}

/** Real API reply may be a bare string or a message object: normalize to AgentMessage. */
interface ApiAgentMessageResponse {
  reply: string | AgentMessage;
  revised_action_id?: string | null;
  agent?: string;
}

function normalizeReply(actionId: string, r: ApiAgentMessageResponse): AgentMessageResponse {
  const reply: AgentMessage =
    typeof r.reply === 'string'
      ? {
          id: `msg_${Date.now().toString(36)}`,
          action_id: actionId,
          agent: r.agent ?? '',
          role: 'agent',
          text: r.reply,
          at: new Date().toISOString(),
          ...(r.revised_action_id ? { revised_action_id: r.revised_action_id } : {}),
        }
      : r.reply;
  return { reply, revised_action_id: r.revised_action_id ?? reply.revised_action_id ?? null };
}

/** POST /actions/{id}/messages {text, by} → {reply, revised_action_id?} */
export function sendAgentMessage(actionId: string, text: string, by: string): Promise<AgentMessageResponse> {
  return IS_MOCK
    ? mock(() => mockApi.sendAgentMessage(actionId, text, by))
    : steeringRequest<ApiAgentMessageResponse>(`/actions/${enc(actionId)}/messages`, json({ text, by })).then((r) =>
        normalizeReply(actionId, r),
      );
}

/** GET /actions/{id}/messages → thread (oldest first; includes the actions it revised). */
export function getAgentThread(actionId: string): Promise<AgentMessage[]> {
  return IS_MOCK
    ? mock(() => mockApi.getAgentThread(actionId))
    : steeringRequest<AgentMessage[] | { messages: AgentMessage[] }>(`/actions/${enc(actionId)}/messages`).then((r) =>
        Array.isArray(r) ? r : (r.messages ?? []),
      );
}

/**
 * POST /actions/{id}/decision {decision: "revise", by, instruction}: the action becomes
 * `superseded` and its agent re-runs with the instruction. Returns the revised action in mock
 * mode; the real API returns the (superseded) action — read `superseded_by` from it.
 */
export function reviseAction(actionId: string, instruction: string, by: string): Promise<Action> {
  const body: RevisionRequest = { decision: 'revise', by, instruction };
  return IS_MOCK
    ? mock(() => mockApi.reviseAction(actionId, instruction, by))
    : steeringRequest<ApiAction>(`/actions/${enc(actionId)}/decision`, json(body))
        .then((a) => adaptAction(a))
        .catch((e: unknown) => {
          // FastAPI rejects the unknown literal "revise" with a 422 until the backend ships it.
          if (e instanceof ApiError && e.status === 422) throw new NotAvailableError();
          throw e;
        });
}

/** GET /agents/{agent}/instructions */
export function getAgentInstructions(agent: string): Promise<AgentInstructions> {
  return IS_MOCK
    ? mock(() => mockApi.getAgentInstructions(agent))
    : steeringRequest<AgentInstructions>(`/agents/${enc(agent)}/instructions`);
}

/** PUT /agents/{agent}/instructions {text, by} */
export function putAgentInstructions(agent: string, text: string, by: string): Promise<AgentInstructions> {
  return IS_MOCK
    ? mock(() => mockApi.putAgentInstructions(agent, text, by))
    : steeringRequest<AgentInstructions>(`/agents/${enc(agent)}/instructions`, {
        method: 'PUT',
        body: JSON.stringify({ text, by }),
      });
}

// --- Orchestrateur : questions en lecture seule sur une exécution ---

export interface OrchestratorTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface OrchestratorStep {
  tool: string;
  arguments: string;
  ok: boolean;
}

export interface OrchestratorReply {
  reply: string;
  steps: OrchestratorStep[];
  model: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number | null;
  duration_ms: number;
}

/**
 * POST /runs/{id}/chat {message, history, by} → réponse de l'orchestrateur (lecture seule).
 * Pas de mock : en mode mock l'écran dit qu'il faut l'API et n'appelle rien.
 */
export function chatWithOrchestrator(
  runId: string,
  message: string,
  history: OrchestratorTurn[],
  by = 'responsable',
): Promise<OrchestratorReply> {
  if (IS_MOCK) return Promise.reject(new ApiError(0, 'L’orchestrateur a besoin de l’API (NEXT_PUBLIC_API_URL).'));
  return request<OrchestratorReply>(`/runs/${enc(runId)}/chat`, json({ message, history, by }));
}
