// Adapter layer: real FastAPI JSON (src/hack/api/models.py, docs/API.md) -> front types (types.ts).
// The UI was written against AGENTS.md §5.4; the backend shipped slightly different shapes.
// Every §5.4 route goes through one of the `adapt*` functions below, and the proposed-extension
// routes (graph, stores, depts, agents, trace-graph) go through `adapt*View` when the backend
// serves them, and are DERIVED client-side from GET /runs/{id} by `derive*` as a fallback.

import {
  catOfDept,
  deptOfItem,
  STATE_LABELS,
  STATES,
  stateOfStore,
  STORES_BY_STATE,
  SUPPLIER_NODE_ID,
} from './constants';
import type {
  Action,
  ActionStatus,
  AgentCall,
  Alert,
  BacktestMisses,
  DecisionKind,
  DeptItem,
  DeptItems,
  DeptSummary,
  FlowEdge,
  FlowGraph,
  FlowNode,
  ForecastHorizon,
  ForecastResponse,
  Impact,
  Reliability,
  Run,
  RunStatus,
  SignalKind,
  StateId,
  StateReport,
  StockoutAlert,
  StoreSummary,
  TimelineStep,
  TraceGraph,
  TraceNode,
} from './types';

// ---------------------------------------------------------------------------
// Raw API shapes (mirror of src/hack/api/models.py — keep in sync)
// ---------------------------------------------------------------------------

export interface ApiAlert {
  state_id: string;
  store_id: string;
  cat_id: string;
  item_id: string;
  series_id: string;
  days_to_stockout: number;
  reliability: Reliability;
}

export interface ApiNeed {
  store_id: string;
  item_id: string;
  qty_median: number;
  qty_q90: number;
}

export interface ApiAction {
  action_id: string;
  run_id: string;
  kind: 'transfer' | 'order';
  stage: 'state' | 'supervisor';
  state_id: string;
  item_id: string;
  cat_id: string;
  series_id: string;
  from_store: string | null;
  to_store: string | null;
  store_id: string | null;
  qty_median: number;
  qty_q90: number;
  qty_decided: number | null;
  reason: string;
  forecast_id: string;
  reliability: Reliability;
  proposed_by: string;
  status: ActionStatus;
  decision: DecisionKind | null;
  decided_by: string;
  decided_at: string | null;
  // Steering (proposed, issue #5): absent until the backend ships revisions.
  supersedes?: string | null;
  superseded_by?: string | null;
  instruction?: string | null;
  /** Everything the agent wrote, including fields not mapped above. */
  payload?: Record<string, unknown>;
}

export interface ApiStateReport {
  state: string;
  summary: string;
  alerts: ApiAlert[];
  transfers: string[];
  unmet_needs: ApiNeed[];
}

export interface ApiSupervisorReport {
  summary: string;
  orders: string[];
  notes: string;
}

export interface ApiTimelineStep {
  step: string;
  agent: string;
  status: 'running' | 'waiting_human' | 'done';
  started_at: string;
  duration_ms: number | null;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  summary: string;
}

export interface ApiBacktestSummary {
  horizon_days: number;
  n_series: number;
  mase: number;
  wql: number;
  coverage_80: number;
  naive_mase: number;
  misses?: BacktestMisses | null;
}

export type ApiRunStatus = RunStatus;

export interface ApiRun {
  run_id: string;
  as_of: string;
  status: ApiRunStatus;
  created_at: string;
  updated_at: string;
  alerts: ApiAlert[];
  states: Record<string, ApiStateReport>;
  supervisor: ApiSupervisorReport | null;
  actions: ApiAction[];
  timeline: ApiTimelineStep[];
  backtest: ApiBacktestSummary | null;
  cost_usd: number;
  langfuse_trace_url: string | null;
  stock_source: string;
  mock: boolean;
  /** Which engine stages are real or placeholders (api/ports.py): forecast / agents -> 'real' | 'stub'. */
  stages?: Record<string, string>;
  error?: string | null;
  impact?: Impact | null;
}

export interface ApiRunSummary {
  run_id: string;
  as_of: string;
  status: ApiRunStatus;
  created_at: string;
  n_alerts: number;
  n_pending: number;
}

interface ApiPoints {
  ts: string[];
  value: number[];
}
interface ApiFan {
  ts: string[];
  median: number[];
  q10: number[];
  q90: number[];
}
export interface ApiForecast {
  series_id: string;
  horizon_days: number;
  step: 'day' | 'week';
  made_at: string;
  model_size: string;
  forecast_id: string;
  history: ApiPoints;
  forecast: ApiFan;
  backtest: ApiFan & { actual: number[] };
}

// ---------------------------------------------------------------------------
// §5.4 adapters
// ---------------------------------------------------------------------------

/** Front horizon (28 days | 13 weeks) -> API `horizon` query param (28 | 91 days). */
export function toApiHorizon(h: ForecastHorizon): 28 | 91 {
  return h === 13 ? 91 : 28;
}

const asState = (s: string): StateId => s as StateId;

const numberOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** Flat API action -> front action with nested `payload`. */
export function adaptAction(a: ApiAction, createdAt?: string): Action {
  const base = {
    action_id: a.action_id,
    run_id: a.run_id,
    status: a.status,
    created_at: createdAt ?? a.decided_at ?? '',
    decided_at: a.decided_at,
    decided_by: a.decided_by || null,
    // qty_final keeps its historical meaning (human edit only); qty_decided is what was signed.
    qty_final: a.decision === 'edit' ? a.qty_decided : null,
    qty_decided: a.qty_decided,
    decision: a.decision,
    stage: a.stage,
    state_id: asState(a.state_id),
    cat_id: a.cat_id,
    series_id: a.series_id,
    supersedes: a.supersedes ?? null,
    superseded_by: a.superseded_by ?? null,
    instruction: a.instruction ?? null,
  };
  const common = {
    item_id: a.item_id,
    qty_median: a.qty_median,
    qty_q90: a.qty_q90,
    reason: a.reason,
    forecast_id: a.forecast_id,
    reliability: a.reliability,
    proposed_by: a.proposed_by,
  };
  if (a.kind === 'transfer') {
    return {
      ...base,
      kind: 'transfer',
      payload: {
        kind: 'transfer',
        ...common,
        from_store: a.from_store ?? '',
        to_store: a.to_store ?? '',
      },
    };
  }
  return {
    ...base,
    kind: 'order',
    payload: {
      kind: 'order',
      ...common,
      store_id: a.store_id ?? '',
      service_level: numberOrNull(a.payload?.service_level),
      qty_service_level: numberOrNull(a.payload?.qty_service_level),
    },
  };
}

const RELIABILITY_RANK: Record<Reliability, number> = {
  reliable: 0,
  watch: 1,
  unreliable: 2,
};

function severityOf(days: number): Alert['severity'] {
  return days <= 7 ? 'high' : days <= 14 ? 'medium' : 'low';
}

/** "dans 3 magasins du Texas" / "à TX_3". */
function wherePhrase(state: StateId, stores: string[]): string {
  if (stores.length === 1) return `à ${stores[0]}`;
  const article = state === 'CA' ? 'de' : 'du';
  return `dans ${stores.length} magasins ${article} ${STATE_LABELS[state] ?? state}`;
}

/**
 * The API returns one alert per (store, item) series. The overview banners expect one alert
 * per state with a human message: group by state, soonest stock-out first.
 */
export function adaptAlerts(raw: ApiAlert[]): Alert[] {
  const byState = new Map<string, ApiAlert[]>();
  for (const a of raw) byState.set(a.state_id, [...(byState.get(a.state_id) ?? []), a]);
  const out: Alert[] = [];
  for (const [stateId, list] of byState) {
    const state = asState(stateId);
    const sorted = [...list].sort((a, b) => a.days_to_stockout - b.days_to_stockout);
    const first = sorted[0];
    const stores = [...new Set(sorted.map((a) => a.store_id))].sort();
    const items = [...new Set(sorted.map((a) => a.item_id))];
    const worst = sorted.reduce<Reliability>(
      (w, a) => (RELIABILITY_RANK[a.reliability] > RELIABILITY_RANK[w] ? a.reliability : w),
      'reliable',
    );
    const what = items.length === 1 ? ` sur ${items[0]}` : ` (${items.length} produits)`;
    out.push({
      alert_id: `alert_${stateId}`,
      state_id: state,
      store_ids: stores,
      item_id: items.length === 1 ? items[0] : null,
      days_to_stockout: first.days_to_stockout,
      // the soonest stock-out drives the banner; worst reliability is surfaced if it is worse
      reliability:
        RELIABILITY_RANK[worst] > RELIABILITY_RANK[first.reliability] ? worst : first.reliability,
      severity: severityOf(first.days_to_stockout),
      message: `Rupture prévue ${wherePhrase(state, stores)} d’ici ${first.days_to_stockout} jours${what}`,
      series_ids: sorted.map((a) => a.series_id),
    });
  }
  return out.sort((a, b) => (a.days_to_stockout ?? 999) - (b.days_to_stockout ?? 999));
}

function adaptStockoutAlert(a: ApiAlert): StockoutAlert {
  return { ...a, state_id: asState(a.state_id) };
}

/**
 * Finished agent steps only (front timeline = finished agent calls): running ones surface via
 * getAgentCalls, human checkpoints (agent "human") only in the trace graph.
 */
function adaptTimeline(steps: ApiTimelineStep[]): TimelineStep[] {
  return steps
    .filter((s) => s.status === 'done' && s.agent !== 'human')
    .map((s) => ({
      step: s.step,
      agent: s.agent,
      status: s.status,
      started_at: s.started_at,
      duration_ms: s.duration_ms ?? 0,
      tokens_in: s.tokens_in,
      tokens_out: s.tokens_out,
      cost_usd: s.cost_usd,
      summary: s.summary,
    }));
}

/** States without a summary have not reported yet: the front expects them absent. */
function adaptStates(
  states: Record<string, ApiStateReport>,
): Partial<Record<StateId, StateReport>> {
  const out: Partial<Record<StateId, StateReport>> = {};
  for (const [k, r] of Object.entries(states)) {
    if (!r.summary && r.transfers.length === 0 && r.alerts.length === 0) continue;
    out[asState(k)] = {
      state: asState(r.state || k),
      summary: r.summary,
      alerts: r.alerts.map((a) => ({
        store_id: a.store_id,
        item_id: a.item_id,
        days_to_stockout: a.days_to_stockout,
        reliability: a.reliability,
      })),
      transfers: r.transfers,
      unmet_needs: r.unmet_needs,
    };
  }
  return out;
}

export function adaptRun(r: ApiRun): Run {
  return {
    run_id: r.run_id,
    status: r.status,
    as_of: r.as_of,
    alerts: adaptAlerts(r.alerts),
    stockout_alerts: r.alerts.map(adaptStockoutAlert),
    states: adaptStates(r.states),
    supervisor: r.supervisor,
    actions: r.actions.map((a) => adaptAction(a, r.created_at)),
    timeline: adaptTimeline(r.timeline),
    backtest: r.backtest,
    cost_usd: r.cost_usd,
    langfuse_trace_url: r.langfuse_trace_url,
    created_at: r.created_at,
    updated_at: r.updated_at,
    stock_source: r.stock_source,
    mock: r.mock,
    stages: r.stages ?? {},
    error: r.error ?? null,
    impact: r.impact ?? null,
  };
}

/** Sums `values` into consecutive 7-day buckets aligned on the END (the last bucket ends on as_of). */
function weekly(ts: string[], values: number[]): { ts: string[]; values: number[] } {
  const outTs: string[] = [];
  const outV: number[] = [];
  for (let end = ts.length; end - 7 >= 0; end -= 7) {
    outTs.unshift(ts[end - 1]);
    outV.unshift(values.slice(end - 7, end).reduce((a, v) => a + v, 0));
  }
  return { ts: outTs, values: outV };
}

/**
 * API forecast (separate history / forecast / backtest blocks) -> front response on a single
 * axis (history then horizon, nulls elsewhere). Weekly forecasts (horizon 91) come with daily
 * history and a daily 28-day backtest: they are summed into weeks so the chart has one scale.
 */
export function adaptForecast(f: ApiForecast): ForecastResponse {
  let histTs = f.history.ts;
  let histV = f.history.value;
  let bt = {
    ts: f.backtest.ts,
    actual: f.backtest.actual,
    predicted: f.backtest.median,
  };
  if (f.step === 'week') {
    const h = weekly(histTs, histV);
    histTs = h.ts;
    histV = h.values;
    const a = weekly(f.backtest.ts, f.backtest.actual);
    const p = weekly(f.backtest.ts, f.backtest.median);
    bt = { ts: a.ts, actual: a.values, predicted: p.values };
  }
  const nH = histTs.length;
  const nF = f.forecast.ts.length;
  const nulls = (n: number) => Array<null>(n).fill(null);
  const median: (number | null)[] = [...nulls(nH), ...f.forecast.median];
  const q10: (number | null)[] = [...nulls(nH), ...f.forecast.q10];
  const q90: (number | null)[] = [...nulls(nH), ...f.forecast.q90];
  if (nH > 0) {
    // connect the fan to the last observed point (same convention as the mock)
    const last = histV[nH - 1];
    median[nH - 1] = last;
    q10[nH - 1] = last;
    q90[nH - 1] = last;
  }
  return {
    ts: [...histTs, ...f.forecast.ts],
    history: [...histV, ...nulls(nF)],
    median,
    q10,
    q90,
    backtest: bt,
  };
}

// ---------------------------------------------------------------------------
// Proposed-extension routes, derived client-side from GET /runs/{id}
// ---------------------------------------------------------------------------

/** Stock and demand are not served by the API yet: KPIs carry alerts only. */
const NO_STOCK = {
  on_hand: 0,
  demand_median: 0,
  demand_q90: 0,
  stock_known: false,
} as const;

export function actionToEdge(a: Action): FlowEdge {
  const p = a.payload;
  const dept = deptOfItem(p.item_id);
  const qty = a.qty_decided ?? a.qty_final ?? p.qty_median;
  return {
    id: `edge_${a.action_id}`,
    source: p.kind === 'transfer' ? p.from_store : SUPPLIER_NODE_ID,
    target: p.kind === 'transfer' ? p.to_store : p.store_id,
    kind: a.kind,
    action_id: a.action_id,
    item_id: p.item_id,
    dept_id: dept,
    cat_id: a.cat_id ?? catOfDept(dept),
    qty_median: qty,
    qty_q90: Math.max(p.qty_q90, qty),
    reliability: p.reliability,
    status: a.status,
    reason: p.reason,
    proposed_by: p.proposed_by,
  };
}

function runStates(run: Run): StateId[] {
  const fromAlerts = new Set((run.stockout_alerts ?? []).map((a) => a.state_id));
  const fromActions = new Set(
    run.actions.map((a) =>
      stateOfStore(a.kind === 'transfer' ? a.payload.to_store : a.payload.store_id),
    ),
  );
  const present = STATES.filter((s) => fromAlerts.has(s) || fromActions.has(s) || run.states[s]);
  return present.length ? present : STATES;
}

function storeNode(run: Run, store: string, deptId?: string): FlowNode {
  const alerts = (run.stockout_alerts ?? []).filter(
    (a) => a.store_id === store && (!deptId || deptOfItem(a.item_id) === deptId),
  );
  const days = alerts.map((a) => a.days_to_stockout);
  const outgoing = run.actions.some(
    (a) =>
      a.kind === 'transfer' &&
      a.payload.from_store === store &&
      (!deptId || deptOfItem(a.payload.item_id) === deptId),
  );
  return {
    id: store,
    type: 'store',
    label: store,
    state_id: stateOfStore(store),
    store_id: store,
    kpis: {
      ...NO_STOCK,
      days_to_stockout: days.length ? Math.min(...days) : null,
      n_alerts: alerts.length,
    },
    status: alerts.length > 0 ? 'need' : outgoing ? 'surplus' : 'ok',
  };
}

export function deriveFlowGraph(
  run: Run,
  filters: { state?: StateId; dept_id?: string } = {},
): FlowGraph {
  const states = filters.state ? [filters.state] : runStates(run);
  const nodes: FlowNode[] = [];
  const storeIds: string[] = [];
  for (const state of states) {
    const stores = STORES_BY_STATE[state].map((s) => storeNode(run, s, filters.dept_id));
    storeIds.push(...STORES_BY_STATE[state]);
    const days = stores.map((n) => n.kpis.days_to_stockout).filter((d): d is number => d !== null);
    const nAlerts = stores.reduce((a, n) => a + n.kpis.n_alerts, 0);
    nodes.push({
      id: `hub_${state}`,
      type: 'state_hub',
      label: STATE_LABELS[state],
      state_id: state,
      kpis: {
        ...NO_STOCK,
        days_to_stockout: days.length ? Math.min(...days) : null,
        n_alerts: nAlerts,
      },
      status: nAlerts > 0 ? 'need' : 'ok',
    });
    nodes.push(...stores);
  }
  nodes.push({
    id: SUPPLIER_NODE_ID,
    type: 'supplier',
    label: 'Fournisseurs',
    kpis: { ...NO_STOCK, days_to_stockout: null, n_alerts: 0 },
    status: 'ok',
  });
  const storeSet = new Set(storeIds);
  const edges = run.actions
    .map(actionToEdge)
    .filter(
      (e) => storeSet.has(e.target) && (e.source === SUPPLIER_NODE_ID || storeSet.has(e.source)),
    )
    .filter((e) => !filters.dept_id || e.dept_id === filters.dept_id);
  return { nodes, edges };
}

/**
 * Flows (incoming / outgoing actions) are real. Per-dept stock / demand is not in the run yet
 * (M5 has no inventory and the API does not expose the simulated stock): `depts` lists only the
 * depts the run flags (alerts, transfer sources), with `stock_known: false`.
 */
export function deriveStoreSummary(run: Run, storeId: string, deptId?: string): StoreSummary {
  const edges = run.actions.map(actionToEdge).filter((e) => !deptId || e.dept_id === deptId);
  const deptIds = new Set<string>();
  for (const a of run.stockout_alerts ?? [])
    if (a.store_id === storeId) deptIds.add(deptOfItem(a.item_id));
  for (const a of run.actions)
    if (a.kind === 'transfer' && a.payload.from_store === storeId)
      deptIds.add(deptOfItem(a.payload.item_id));
  const depts: DeptSummary[] = [...deptIds]
    .filter((d) => !deptId || d === deptId)
    .sort()
    .map((d) => {
      const items = deriveDeptItems(run, storeId, d).items;
      const days = items.map((i) => i.days_to_stockout).filter((x): x is number => x !== null);
      const worst = items.reduce<Reliability>(
        (w, i) => (RELIABILITY_RANK[i.reliability] > RELIABILITY_RANK[w] ? i.reliability : w),
        'reliable',
      );
      return {
        dept_id: d,
        cat_id: catOfDept(d),
        on_hand: 0,
        demand_median: 0,
        demand_q90: 0,
        gap_median: 0,
        gap_q90: 0,
        days_to_stockout: days.length ? Math.min(...days) : null,
        reliability: worst,
        n_items_at_risk: items.filter((i) => i.kind === 'need').length,
        stock_known: false,
      };
    });
  return {
    store_id: storeId,
    state_id: stateOfStore(storeId),
    depts,
    incoming: edges.filter((e) => e.target === storeId),
    outgoing: edges.filter((e) => e.source === storeId),
  };
}

/**
 * Items the run knows about in this store x dept: stock-out alerts (need) and transfer sources
 * (surplus). Item-level stock / demand is not served yet (`stock_known: false`), but each row
 * carries its real `series_id`, so the fan chart (GET /forecast) opens on click.
 */
export function deriveDeptItems(run: Run, storeId: string, deptId: string): DeptItems {
  const items = new Map<string, DeptItem>();
  const base = {
    on_hand: 0,
    demand_median: 0,
    demand_q90: 0,
    stock_known: false,
  };
  for (const a of run.stockout_alerts ?? []) {
    if (a.store_id !== storeId || deptOfItem(a.item_id) !== deptId) continue;
    const prev = items.get(a.item_id);
    if (prev && (prev.days_to_stockout ?? 999) <= a.days_to_stockout) continue;
    items.set(a.item_id, {
      ...base,
      item_id: a.item_id,
      series_id: a.series_id,
      days_to_stockout: a.days_to_stockout,
      reliability: a.reliability,
      kind: 'need',
    });
  }
  for (const a of run.actions) {
    if (a.kind !== 'transfer' || a.payload.from_store !== storeId) continue;
    const item = a.payload.item_id;
    if (deptOfItem(item) !== deptId || items.has(item)) continue;
    items.set(item, {
      ...base,
      item_id: item,
      series_id: `${item}_${storeId}`,
      days_to_stockout: null,
      reliability: a.payload.reliability,
      kind: 'surplus',
    });
  }
  const list = [...items.values()].sort(
    (a, b) => (a.days_to_stockout ?? 999) - (b.days_to_stockout ?? 999),
  );
  return { store_id: storeId, dept_id: deptId, items: list };
}

const LLM_AGENT = /^(state_agent_|supervisor)/;

function modelOf(agent: string): string {
  if (agent === 'forecast_pipeline' || agent === 'forecast_chain') return 'timestral';
  return LLM_AGENT.test(agent) ? 'non communiqué' : '—';
}

/** Agent calls = timeline steps run by an agent (human checkpoints excluded). */
export function deriveAgentCalls(r: ApiRun): AgentCall[] {
  const now = Date.now();
  return r.timeline
    .filter((s) => s.agent !== 'human' && s.status !== 'waiting_human')
    .map((s) => {
      const running = s.status === 'running';
      return {
        agent: s.agent,
        step: s.step,
        status: running ? 'running' : 'done',
        model: modelOf(s.agent),
        started_at: s.started_at,
        duration_ms: s.duration_ms ?? Math.max(0, now - new Date(s.started_at).getTime()),
        tokens_in: s.tokens_in,
        tokens_out: s.tokens_out,
        cost_usd: s.cost_usd,
        summary: s.summary || (running ? 'En cours…' : ''),
        langfuse_observation_url: r.langfuse_trace_url ?? '',
      };
    });
}

/** Two-level tree: the run, then one node per timeline step, all pointing at the run trace URL. */
export function deriveTraceGraph(r: ApiRun): TraceGraph {
  const url = r.langfuse_trace_url ?? '';
  const now = Date.now();
  const children: TraceNode[] = r.timeline.map((s, i) => ({
    id: `step_${i}_${s.step}`,
    parent_id: 'root',
    name: s.step,
    type: s.agent === 'human' ? 'event' : s.tokens_in || s.tokens_out ? 'generation' : 'span',
    agent: s.agent,
    model: s.agent === 'human' ? undefined : modelOf(s.agent),
    latency_ms: s.duration_ms ?? Math.max(0, now - new Date(s.started_at).getTime()),
    tokens_in: s.tokens_in || undefined,
    tokens_out: s.tokens_out || undefined,
    cost_usd: s.cost_usd || undefined,
    status: 'ok',
    langfuse_url: url,
  }));
  const root: TraceNode = {
    id: 'root',
    parent_id: null,
    name: `run ${r.run_id}`,
    type: 'span',
    latency_ms: children.reduce((a, n) => a + n.latency_ms, 0),
    status: r.status === 'failed' ? 'error' : 'ok',
    langfuse_url: url,
  };
  return {
    trace_id: r.run_id,
    langfuse_trace_url: url,
    nodes: [root, ...children],
  };
}

// ---------------------------------------------------------------------------
// Extension routes served by the backend (src/hack/api/views.py, docs/api-graphe.md).
// Each `adapt*View` validates the raw JSON and maps it to the front type; it throws a
// ShapeError on a mismatch so api.ts falls back to the `derive*` functions above.
// ---------------------------------------------------------------------------

/** The backend answered, but not with the shape the front expects. */
export class ShapeError extends Error {
  constructor(what: string) {
    super(`Réponse API inattendue (${what})`);
    this.name = 'ShapeError';
  }
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
function obj(v: unknown, what: string): Obj {
  if (!isObj(v)) throw new ShapeError(what);
  return v;
}
function arr(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new ShapeError(what);
  return v;
}
function str(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new ShapeError(what);
  return v;
}
const num = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const numOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const numOrUndef = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

const RELIABILITIES: Reliability[] = ['reliable', 'watch', 'unreliable'];
const reliability = (v: unknown): Reliability =>
  RELIABILITIES.includes(v as Reliability) ? (v as Reliability) : 'watch';
const SIGNALS: SignalKind[] = ['need', 'surplus', 'ok'];
const signal = (v: unknown): SignalKind => (SIGNALS.includes(v as SignalKind) ? (v as SignalKind) : 'ok');

/** Backend edge: same fields as FlowEdge plus `qty_decided`; the drawn qty is the signed one. */
function adaptEdgeView(raw: unknown): FlowEdge {
  const e = obj(raw, 'edge');
  const kind = e.kind === 'order' ? 'order' : e.kind === 'transfer' ? 'transfer' : null;
  if (!kind) throw new ShapeError('edge.kind');
  const item = str(e.item_id, 'edge.item_id');
  const dept = optStr(e.dept_id) ?? deptOfItem(item);
  const qty = numOrNull(e.qty_decided) ?? num(e.qty_median);
  return {
    id: str(e.id, 'edge.id'),
    source: str(e.source, 'edge.source'),
    target: str(e.target, 'edge.target'),
    kind,
    action_id: str(e.action_id, 'edge.action_id'),
    item_id: item,
    dept_id: dept,
    cat_id: optStr(e.cat_id) ?? catOfDept(dept),
    qty_median: qty,
    qty_q90: Math.max(num(e.qty_q90), qty),
    reliability: reliability(e.reliability),
    status: (optStr(e.status) ?? 'pending') as ActionStatus,
    reason: typeof e.reason === 'string' ? e.reason : '',
    proposed_by: typeof e.proposed_by === 'string' ? e.proposed_by : '',
  };
}

/** Backend KPIs carry `stock_known` and `demand_known`: the front shows stock only if both. */
const known = (k: Obj): boolean => bool(k.stock_known, true) && bool(k.demand_known, true);

const NODE_TYPES: FlowNode['type'][] = ['store', 'supplier', 'state_hub'];

/** GET /runs/{id}/graph */
export function adaptFlowGraphView(raw: unknown): FlowGraph {
  const g = obj(raw, 'graph');
  const nodes = arr(g.nodes, 'graph.nodes').map((rn): FlowNode => {
    const n = obj(rn, 'node');
    const type = n.type as FlowNode['type'];
    if (!NODE_TYPES.includes(type)) throw new ShapeError('node.type');
    const k = obj(n.kpis, 'node.kpis');
    const id = str(n.id, 'node.id');
    return {
      id,
      type,
      label: optStr(n.label) ?? id,
      ...(optStr(n.state_id) ? { state_id: n.state_id as StateId } : {}),
      ...(optStr(n.store_id) ? { store_id: n.store_id as string } : {}),
      kpis: {
        on_hand: num(k.on_hand),
        demand_median: num(k.demand_median),
        demand_q90: num(k.demand_q90),
        days_to_stockout: numOrNull(k.days_to_stockout),
        n_alerts: num(k.n_alerts),
        stock_known: known(k),
      },
      status: signal(n.status),
    };
  });
  if (!nodes.length) throw new ShapeError('graph vide');
  return { nodes, edges: arr(g.edges, 'graph.edges').map(adaptEdgeView) };
}

/** GET /runs/{id}/stores/{store_id} */
export function adaptStoreSummaryView(raw: unknown): StoreSummary {
  const s = obj(raw, 'store');
  const storeId = str(s.store_id, 'store.store_id');
  return {
    store_id: storeId,
    state_id: (optStr(s.state_id) ?? stateOfStore(storeId)) as StateId,
    depts: arr(s.depts, 'store.depts').map((rd): DeptSummary => {
      const d = obj(rd, 'dept');
      const dept = str(d.dept_id, 'dept.dept_id');
      return {
        dept_id: dept,
        cat_id: optStr(d.cat_id) ?? catOfDept(dept),
        on_hand: num(d.on_hand),
        demand_median: num(d.demand_median),
        demand_q90: num(d.demand_q90),
        gap_median: num(d.gap_median),
        gap_q90: num(d.gap_q90),
        days_to_stockout: numOrNull(d.days_to_stockout),
        reliability: reliability(d.reliability),
        n_items_at_risk: num(d.n_items_at_risk),
        stock_known: known(d),
      };
    }),
    incoming: arr(s.incoming, 'store.incoming').map(adaptEdgeView),
    outgoing: arr(s.outgoing, 'store.outgoing').map(adaptEdgeView),
  };
}

/** GET /runs/{id}/stores/{store_id}/depts/{dept_id} */
export function adaptDeptItemsView(raw: unknown): DeptItems {
  const d = obj(raw, 'dept');
  const storeId = str(d.store_id, 'dept.store_id');
  return {
    store_id: storeId,
    dept_id: str(d.dept_id, 'dept.dept_id'),
    items: arr(d.items, 'dept.items').map((ri): DeptItem => {
      const i = obj(ri, 'item');
      const item = str(i.item_id, 'item.item_id');
      return {
        item_id: item,
        series_id: optStr(i.series_id) ?? `${item}_${storeId}`,
        on_hand: num(i.on_hand),
        demand_median: num(i.demand_median),
        demand_q90: num(i.demand_q90),
        days_to_stockout: numOrNull(i.days_to_stockout),
        reliability: reliability(i.reliability),
        kind: signal(i.kind),
        stock_known: known(i),
      };
    }),
  };
}

const CALL_STATUSES: AgentCall['status'][] = ['queued', 'running', 'done', 'error'];

/** One agent call (GET /runs/{id}/agents item, POST .../rerun response). Empty model → label. */
export function adaptAgentCallView(raw: unknown): AgentCall {
  const c = obj(raw, 'agent call');
  const agent = str(c.agent, 'call.agent');
  const status = CALL_STATUSES.includes(c.status as AgentCall['status'])
    ? (c.status as AgentCall['status'])
    : 'done';
  return {
    agent,
    step: typeof c.step === 'string' ? c.step : agent,
    status,
    model: optStr(c.model) ?? modelOf(agent),
    started_at: typeof c.started_at === 'string' ? c.started_at : '',
    duration_ms: num(c.duration_ms),
    tokens_in: num(c.tokens_in),
    tokens_out: num(c.tokens_out),
    cost_usd: num(c.cost_usd),
    summary: typeof c.summary === 'string' ? c.summary : status === 'running' ? 'En cours…' : '',
    langfuse_observation_url: typeof c.langfuse_observation_url === 'string' ? c.langfuse_observation_url : '',
  };
}

/** GET /runs/{id}/agents */
export function adaptAgentCallsView(raw: unknown): AgentCall[] {
  return arr(raw, 'agents').map(adaptAgentCallView);
}

const TRACE_TYPES: TraceNode['type'][] = ['span', 'generation', 'tool', 'event'];

/** GET /runs/{id}/trace-graph — nulls (tokens, cost, model) become undefined; `source` dropped. */
export function adaptTraceGraphView(raw: unknown): TraceGraph {
  const t = obj(raw, 'trace-graph');
  const nodes = arr(t.nodes, 'trace.nodes').map((rn): TraceNode => {
    const n = obj(rn, 'trace node');
    const agent = optStr(n.agent);
    const type = TRACE_TYPES.includes(n.type as TraceNode['type']) ? (n.type as TraceNode['type']) : 'span';
    return {
      id: str(n.id, 'trace.id'),
      parent_id: typeof n.parent_id === 'string' ? n.parent_id : null,
      name: typeof n.name === 'string' ? n.name : '',
      type,
      ...(agent ? { agent } : {}),
      ...(optStr(n.model) ? { model: n.model as string } : {}),
      latency_ms: num(n.latency_ms),
      tokens_in: numOrUndef(n.tokens_in),
      tokens_out: numOrUndef(n.tokens_out),
      cost_usd: numOrUndef(n.cost_usd),
      status: n.status === 'error' ? 'error' : 'ok',
      langfuse_url: typeof n.langfuse_url === 'string' ? n.langfuse_url : '',
    };
  });
  if (!nodes.length) throw new ShapeError('trace vide');
  return {
    trace_id: typeof t.trace_id === 'string' ? t.trace_id : '',
    langfuse_trace_url: typeof t.langfuse_trace_url === 'string' ? t.langfuse_trace_url : '',
    nodes,
  };
}

/** Backend error messages are English: translate the ones a user can hit. */
export function frenchDetail(status: number, detail: string): string {
  if (status === 409 && /already decided/i.test(detail)) return 'Action déjà décidée.';
  if (status === 409 && /qty is required/i.test(detail))
    return 'Quantité requise pour une modification.';
  if (status === 404 && /unknown action/i.test(detail)) return 'Action inconnue.';
  if (status === 404 && /unknown run/i.test(detail)) return 'Exécution inconnue.';
  if (status === 404 && /no finished run/i.test(detail))
    return 'Aucune exécution terminée pour l’instant.';
  return detail;
}
