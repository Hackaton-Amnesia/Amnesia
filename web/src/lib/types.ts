// Types mirroring AGENTS.md §5.2 / §5.3 / §5.4 (HTTP API contract).
// Field names stay snake_case to match the JSON returned by the FastAPI backend.

export type StateId = 'CA' | 'TX' | 'WI';
export type StoreId =
  'CA_1' | 'CA_2' | 'CA_3' | 'CA_4' | 'TX_1' | 'TX_2' | 'TX_3' | 'WI_1' | 'WI_2' | 'WI_3';
export type CatId = 'FOODS' | 'HOBBIES' | 'HOUSEHOLD';
export type DeptId =
  'FOODS_1' | 'FOODS_2' | 'FOODS_3' | 'HOBBIES_1' | 'HOBBIES_2' | 'HOUSEHOLD_1' | 'HOUSEHOLD_2';

export type RunStatus =
  | 'forecasting'
  | 'state_planning'
  | 'awaiting_state_approval'
  | 'supervising'
  | 'awaiting_supervisor_approval'
  | 'done'
  | 'failed';

export type Reliability = 'reliable' | 'watch' | 'unreliable';
export type ActionKind = 'transfer' | 'order';
export type ActionStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'executed_sandbox'
  /** Replaced by a revised proposal after a human steered the agent (see `superseded_by`). */
  | 'superseded';
export type SignalKind = 'need' | 'surplus' | 'ok';

/** §5.2 actions.payload, kind = transfer */
export interface TransferPayload {
  kind: 'transfer';
  item_id: string;
  from_store: string;
  to_store: string;
  qty_median: number;
  qty_q90: number;
  reason: string;
  forecast_id: string;
  reliability: Reliability;
  proposed_by: string; // e.g. "state_agent_TX"
}

/** §5.2 actions.payload, kind = order */
export interface OrderPayload {
  kind: 'order';
  item_id: string;
  store_id: string;
  qty_median: number;
  qty_q90: number;
  reason: string;
  forecast_id: string;
  reliability: Reliability;
  proposed_by: string; // "supervisor"
  /** Target service level of the category (0.98 = 98 %), set by the supervisor. */
  service_level?: number | null;
  /** Units at that service level; what a plain approval signs (real API). */
  qty_service_level?: number | null;
}

export type ActionPayload = TransferPayload | OrderPayload;

interface ActionBase {
  action_id: string;
  run_id: string;
  status: ActionStatus;
  created_at: string;
  decided_at?: string | null;
  decided_by?: string | null;
  /** Quantity set by the human on an `edit` decision (null otherwise). */
  qty_final?: number | null;
  // --- Real API fields (src/hack/api/models.py Action), absent in mock mode ---
  /** What the human signed off: `qty` on edit, `qty_q90` on approve (real API), null if pending/rejected. */
  qty_decided?: number | null;
  decision?: DecisionKind | null;
  /** Human checkpoint the action belongs to: transfers = state, orders = supervisor. */
  stage?: 'state' | 'supervisor';
  state_id?: StateId;
  cat_id?: string;
  series_id?: string;
  // --- Steering (proposed API extension, issue #5) ---
  /** On a revised proposal: the action it replaces. */
  supersedes?: string | null;
  /** On a superseded action: the revised proposal that replaced it. */
  superseded_by?: string | null;
  /** Human instruction that triggered this revision (on the revised action). */
  instruction?: string | null;
  /** Express handling asked by the human (shorter lead time, extra cost). Mock only for now. */
  urgent?: boolean | null;
}
export interface TransferAction extends ActionBase {
  kind: 'transfer';
  payload: TransferPayload;
}
export interface OrderAction extends ActionBase {
  kind: 'order';
  payload: OrderPayload;
}
export type Action = TransferAction | OrderAction;

/**
 * Run-level alert. §5.4 lists `alerts[]` without a shape; this mirrors the
 * StateReport alert (§5.3) plus a human message. Backend may add fields.
 */
export interface Alert {
  alert_id: string;
  state_id: StateId;
  store_ids: string[];
  item_id?: string | null;
  days_to_stockout: number | null;
  reliability: Reliability;
  severity: 'high' | 'medium' | 'low';
  message: string; // e.g. "rupture prévue dans 3 magasins du Texas d'ici 9 jours"
  /** Real API: the per-series alerts grouped into this banner. */
  series_ids?: string[];
}

/** Real API run alert: one per (store, item) series, soonest first. */
export interface StockoutAlert {
  state_id: StateId;
  store_id: string;
  cat_id: string;
  item_id: string;
  series_id: string;
  days_to_stockout: number;
  reliability: Reliability;
}

/** §5.3 StateReport.alerts[] */
export interface StateAlert {
  store_id: string;
  item_id: string;
  days_to_stockout: number | null;
  reliability: Reliability;
}

export interface UnmetNeed {
  store_id: string;
  item_id: string;
  qty_median: number;
  qty_q90: number;
}

/** §5.3 StateReport */
export interface StateReport {
  state: StateId;
  summary: string;
  alerts: StateAlert[];
  transfers: string[]; // action_ids
  unmet_needs: UnmetNeed[];
}

/** §5.3 SupervisorReport */
export interface SupervisorReport {
  summary: string;
  orders: string[]; // action_ids
  notes: string;
}

/** §5.4 timeline[] */
export interface TimelineStep {
  step: string;
  agent: string;
  /** Real API only; the front timeline keeps finished steps. */
  status?: 'running' | 'waiting_human' | 'done';
  started_at: string;
  duration_ms: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  summary: string;
}

export interface Backtest {
  mase: number;
  wql: number;
  coverage_80: number;
  n_series: number;
  /** Real API extras. */
  horizon_days?: number;
  naive_mase?: number;
  /** Séries où Timestral fait pire que le naïf saisonnier (API réelle). */
  misses?: BacktestMisses | null;
}

export interface BacktestMisses {
  n_worse_than_naive: number;
  share_worse_than_naive: number | null;
  worst: { series_id: string; mase: number; naive_mase: number }[];
}

/** Effet chiffré des actions approuvées (GET /runs/{id}, bloc `impact`). */
export interface Impact {
  needs_total: number;
  needs_covered: number;
  needs_pending: number;
  needs_rejected: number;
  needs_uncovered: number;
  units_secured: number;
  units_at_stake_median: number;
  units_at_stake_q90: number;
  revenue_protected_usd: number | null;
  prices_known: boolean;
  summary: string;
}

/** §5.4 GET /runs/{run_id} */
export interface Run {
  run_id: string;
  status: RunStatus;
  as_of: string; // YYYY-MM-DD
  alerts: Alert[];
  /** Null / partial while the state agents have not reported yet. */
  states: Partial<Record<StateId, StateReport>>;
  supervisor: SupervisorReport | null;
  actions: Action[];
  timeline: TimelineStep[];
  backtest: Backtest | null;
  cost_usd: number;
  langfuse_trace_url: string | null;
  /** Absent en mode mock et sur les exécutions d'avant ce bloc. */
  impact?: Impact | null;
  // --- Real API extras (absent in mock mode) ---
  /** Raw per-series alerts (`alerts` above is grouped per state for the banners). */
  stockout_alerts?: StockoutAlert[];
  created_at?: string;
  updated_at?: string;
  /** "synthetic": M5 has no inventory, stock levels are simulated. */
  stock_source?: string;
  mock?: boolean;
  /** Engine stages (forecast, agents): 'real' or 'stub'. Stub content is never real data and must be labelled. */
  stages?: Record<string, string>;
  error?: string | null;
}

/** GET /runs (real API) */
export interface RunSummary {
  run_id: string;
  as_of: string;
  status: RunStatus;
  created_at: string;
  n_alerts: number;
  n_pending: number;
}

/** §5.4 POST /runs body */
export interface CreateRunRequest {
  as_of: string;
  states?: StateId[];
}
export interface CreateRunResponse {
  run_id: string;
}

export type ForecastHorizon = 28 | 13; // 28 days daily, 13 weeks weekly

/** §5.4 GET /runs/{run_id}/forecast */
export interface ForecastResponse {
  ts: string[]; // full axis: history then horizon
  history: (number | null)[]; // null on horizon dates
  median: (number | null)[]; // null on history dates
  q10: (number | null)[];
  q90: (number | null)[];
  backtest: {
    ts: string[];
    actual: number[];
    predicted: number[];
  };
}

/** §5.4 POST /actions/{action_id}/decision */
export type DecisionKind = 'approve' | 'edit' | 'reject';
export interface Decision {
  decision: DecisionKind;
  qty?: number; // required for `edit`
  by: string;
}

// --- Proposed API extension (not yet in AGENTS.md §5.4) ---
// Agreed with the web lot only; the backend lot has not validated these yet.

export interface FlowNodeKpis {
  on_hand: number;
  demand_median: number;
  demand_q90: number;
  days_to_stockout: number | null;
  n_alerts: number;
  /** false when derived client-side from the real API: stock / demand are not served yet. */
  stock_known?: boolean;
}

export interface FlowNode {
  id: string;
  type: 'store' | 'supplier' | 'state_hub';
  label: string;
  state_id?: StateId;
  store_id?: string;
  kpis: FlowNodeKpis;
  status: SignalKind;
}

export interface FlowEdge {
  id: string;
  source: string; // FlowNode.id (store id, or "supplier")
  target: string;
  kind: ActionKind;
  action_id: string;
  item_id: string;
  dept_id: string;
  cat_id: string;
  qty_median: number;
  qty_q90: number;
  reliability: Reliability;
  status: ActionStatus;
  reason: string;
  proposed_by: string;
}

/** GET /runs/{id}/graph?state=&dept_id= */
export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface DeptSummary {
  dept_id: string;
  cat_id: string;
  on_hand: number;
  demand_median: number;
  demand_q90: number;
  gap_median: number; // on_hand - demand ; negative = need
  gap_q90: number;
  days_to_stockout: number | null;
  reliability: Reliability;
  n_items_at_risk: number;
  /** false when derived client-side from the real API: stock / demand are not served yet. */
  stock_known?: boolean;
}

/** GET /runs/{id}/stores/{store_id}?dept_id= */
export interface StoreSummary {
  store_id: string;
  state_id: StateId;
  depts: DeptSummary[];
  incoming: FlowEdge[];
  outgoing: FlowEdge[];
}

export interface DeptItem {
  item_id: string;
  series_id: string; // e.g. "HOUSEHOLD_1_118_TX_3" -> use with getForecast
  on_hand: number;
  demand_median: number;
  demand_q90: number;
  days_to_stockout: number | null;
  reliability: Reliability;
  kind: SignalKind;
  /** false when derived client-side from the real API: stock / demand are not served yet. */
  stock_known?: boolean;
}

/** GET /runs/{id}/stores/{store_id}/depts/{dept_id} */
export interface DeptItems {
  store_id: string;
  dept_id: string;
  items: DeptItem[];
}

export type AgentCallStatus = 'queued' | 'running' | 'done' | 'error';

/** GET /runs/{id}/agents ; POST /runs/{id}/agents/{agent}/rerun */
export interface AgentCall {
  agent: string; // "forecast_chain" | "state_agent_CA" | "state_agent_TX" | "state_agent_WI" | "supervisor"
  step: string;
  status: AgentCallStatus;
  model: string;
  started_at: string;
  duration_ms: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  summary: string;
  langfuse_observation_url: string;
}

export type AgentModel = 'mistral-small-latest' | 'mistral-large-4';

export interface RerunRequest {
  model: AgentModel;
}

export interface TraceNode {
  id: string;
  parent_id: string | null;
  name: string;
  type: 'span' | 'generation' | 'tool' | 'event';
  agent?: string;
  model?: string;
  latency_ms: number;
  tokens_in?: number;
  tokens_out?: number;
  cost_usd?: number;
  status: 'ok' | 'error';
  langfuse_url: string;
}

/** GET /runs/{id}/trace-graph */
export interface TraceGraph {
  trace_id: string;
  langfuse_trace_url: string;
  nodes: TraceNode[];
}

// --- Steering: free-text conversation with an agent (proposed API extension, issue #5) ---

/** One message of the conversation about an action (or with an agent in general). */
export interface AgentMessage {
  id: string;
  action_id?: string;
  /** Agent the conversation is with (the action's `proposed_by`). */
  agent: string;
  role: 'human' | 'agent';
  /** Human signature (role = human). */
  by?: string;
  text: string;
  at: string;
  /** Agent message that produced a revised proposal: id of the new action. */
  revised_action_id?: string;
}

/** POST /actions/{id}/messages {text, by} */
export interface AgentMessageRequest {
  text: string;
  by: string;
}

/** POST /actions/{id}/messages response (normalized front shape). */
export interface AgentMessageResponse {
  reply: AgentMessage;
  revised_action_id?: string | null;
  /** Mock only: the revised action, so the UI can show before → after without a refetch. */
  revised_action?: Action | null;
}

/** POST /actions/{id}/decision {decision: "revise", by, instruction} */
export interface RevisionRequest {
  decision: 'revise';
  by: string;
  instruction: string;
}

/** GET/PUT /agents/{agent}/instructions — standing instructions injected in the agent prompt. */
export interface AgentInstructions {
  agent: string;
  text: string;
  by: string;
  updated_at: string;
  version: number;
}
