// In-memory mock of the Amnesia API (AGENTS.md §5.4 + proposed extension).
// Lives in the browser module scope: state survives client navigation, resets on full reload.
// Data matches demo/SCRIPT.md (as_of 2016-04-24, Texas alert, TX_1 -> TX_3 transfer 310 / 420...).

import {
  DEPTS,
  SUPPLIER_NODE_ID,
  STATE_LABELS,
  STATES,
  STORES,
  STORES_BY_STATE,
  catOfDept,
  deptOfItem,
  stateOfStore,
} from './constants';
import type {
  Action,
  AgentCall,
  AgentModel,
  Alert,
  CreateRunRequest,
  CreateRunResponse,
  Decision,
  DeptItem,
  DeptItems,
  DeptSummary,
  FlowEdge,
  FlowGraph,
  FlowNode,
  ForecastHorizon,
  ForecastResponse,
  OrderAction,
  Reliability,
  Run,
  StateId,
  StateReport,
  StoreSummary,
  TimelineStep,
  TraceGraph,
  TraceNode,
  TransferAction,
} from './types';

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

export const MOCK_AS_OF = '2016-04-24';
export const MOCK_RUN_ID = 'run_20160424_demo';
const LANGFUSE_BASE = 'https://cloud.langfuse.com/project/amnesia-demo/traces';

/** Phase durations (ms) for the simulated background work. */
const PHASE_MS = { forecasting: 2500, state_planning: 2500, supervising: 2500, rerun: 3000 };

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32 seeded PRNG */
function rng(seed: number | string): () => number {
  let a = typeof seed === 'string' ? hashString(seed) : seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(r: () => number): number {
  const u = Math.max(r(), 1e-9);
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

export function mockLatency(): Promise<void> {
  const ms = 300 + Math.random() * 300;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class MockHttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function traceUrl(traceId: string, observationId?: string): string {
  return observationId
    ? `${LANGFUSE_BASE}/${traceId}?observation=${observationId}`
    : `${LANGFUSE_BASE}/${traceId}`;
}

function daysToStockout(onHand: number, demand28: number): number | null {
  if (demand28 <= 0) return null;
  const d = Math.round(onHand / (demand28 / 28));
  return d < 28 ? d : null;
}

// ---------------------------------------------------------------------------
// Static scenario: proposed actions
// ---------------------------------------------------------------------------

interface TransferSpec {
  id: string;
  item_id: string;
  from: string;
  to: string;
  med: number;
  q90: number;
  rel: Reliability;
  /** Days to stockout at the destination store (drives forced item stock). */
  days: number;
  reason: string;
}

const TRANSFER_SPECS: TransferSpec[] = [
  {
    id: 'act_tx_001',
    item_id: 'HOUSEHOLD_1_118',
    days: 9,
    from: 'TX_1',
    to: 'TX_3',
    med: 310,
    q90: 420,
    rel: 'reliable',
    reason:
      'TX_3 tombe en rupture dans 9 jours sur HOUSEHOLD_1_118 alors que TX_1 a un excédent de 520 unités sur 28 jours. Transférer 310 unités couvre la demande médiane, 420 couvrent le q90. Backtest fiable (MASE 0,71, couverture 81 %).',
  },
  {
    id: 'act_tx_002',
    item_id: 'HOBBIES_1_234',
    days: 12,
    from: 'TX_2',
    to: 'TX_1',
    med: 120,
    q90: 180,
    rel: 'watch',
    reason:
      'TX_1 risque une rupture dans 12 jours sur HOBBIES_1_234 ; TX_2 dispose d’un excédent modéré. La couverture du backtest est basse (64 %) : prévision à surveiller.',
  },
  {
    id: 'act_ca_001',
    item_id: 'HOUSEHOLD_2_045',
    days: 11,
    from: 'CA_1',
    to: 'CA_3',
    med: 140,
    q90: 190,
    rel: 'reliable',
    reason:
      'CA_3 manque de HOUSEHOLD_2_045 d’ici 11 jours ; CA_1 en a trop pour les 4 prochaines semaines. Transfert court, même État.',
  },
  {
    id: 'act_ca_002',
    item_id: 'HOBBIES_2_087',
    days: 13,
    from: 'CA_4',
    to: 'CA_2',
    med: 60,
    q90: 95,
    rel: 'unreliable',
    reason:
      'Prévision pas fiable pour HOBBIES_2_087 (MASE 1,34, pire que le naïf saisonnier). Je propose un petit transfert prudent ; à vérifier par le responsable avant d’engager plus.',
  },
  {
    id: 'act_wi_001',
    item_id: 'HOUSEHOLD_1_302',
    days: 15,
    from: 'WI_2',
    to: 'WI_1',
    med: 85,
    q90: 120,
    rel: 'watch',
    reason:
      'WI_1 descend sous la demande prévue dans 15 jours sur HOUSEHOLD_1_302 ; WI_2 a un excédent. Couverture du backtest à 88 %, MASE 1,05 : à surveiller.',
  },
];

interface OrderSpec {
  id: string;
  item_id: string;
  store: string;
  med: number;
  q90: number;
  rel: Reliability;
  reason: string;
}

const ORDER_SPECS: OrderSpec[] = [
  {
    id: 'act_sup_001',
    item_id: 'FOODS_3_090',
    store: 'CA_3',
    med: 900,
    q90: 1180,
    rel: 'watch',
    reason:
      'Alimentaire : pas de transfert possible (chaîne du froid). CA_3 consomme 32 unités/jour et tombe à zéro dans 11 jours. Commander 900 unités couvre la médiane sur 28 jours, 1 180 le q90. Couverture du backtest à 72 % : à surveiller.',
  },
  {
    id: 'act_sup_002',
    item_id: 'FOODS_2_197',
    store: 'TX_3',
    med: 640,
    q90: 820,
    rel: 'reliable',
    reason:
      'Besoin non couvert remonté par l’agent Texas : aucun magasin texan n’a d’excédent alimentaire. Commande fournisseur directe vers TX_3.',
  },
  {
    id: 'act_sup_003',
    item_id: 'FOODS_1_043',
    store: 'WI_3',
    med: 380,
    q90: 520,
    rel: 'reliable',
    reason:
      'Besoin non couvert remonté par l’agent Wisconsin sur FOODS_1_043 à WI_3 (rupture dans 13 jours).',
  },
];

/** Extra order the supervisor adds when act_tx_002 has been refused. */
const COMPENSATION_ORDER: OrderSpec = {
  id: 'act_sup_004',
  item_id: 'HOBBIES_1_234',
  store: 'TX_1',
  med: 120,
  q90: 180,
  rel: 'watch',
  reason:
    'Le transfert TX_2 → TX_1 sur HOBBIES_1_234 a été refusé par le responsable Texas : le besoin de TX_1 reste ouvert. Je le couvre par une commande fournisseur de même volume.',
};

function forecastId(itemId: string, store: string): string {
  return `fc_${MOCK_AS_OF.replaceAll('-', '')}_${itemId}_${store}_h28`;
}

function makeTransfer(runId: string, s: TransferSpec, createdAt: string): TransferAction {
  const state = stateOfStore(s.from);
  return {
    action_id: s.id,
    run_id: runId,
    kind: 'transfer',
    status: 'pending',
    created_at: createdAt,
    decided_at: null,
    decided_by: null,
    qty_final: null,
    payload: {
      kind: 'transfer',
      item_id: s.item_id,
      from_store: s.from,
      to_store: s.to,
      qty_median: s.med,
      qty_q90: s.q90,
      reason: s.reason,
      forecast_id: forecastId(s.item_id, s.to),
      reliability: s.rel,
      proposed_by: `state_agent_${state}`,
    },
  };
}

function makeOrder(runId: string, s: OrderSpec, createdAt: string): OrderAction {
  return {
    action_id: s.id,
    run_id: runId,
    kind: 'order',
    status: 'pending',
    created_at: createdAt,
    decided_at: null,
    decided_by: null,
    qty_final: null,
    payload: {
      kind: 'order',
      item_id: s.item_id,
      store_id: s.store,
      qty_median: s.med,
      qty_q90: s.q90,
      reason: s.reason,
      forecast_id: forecastId(s.item_id, s.store),
      reliability: s.rel,
      proposed_by: 'supervisor',
    },
  };
}

// ---------------------------------------------------------------------------
// Static scenario: stock / demand per store x dept x item
// ---------------------------------------------------------------------------

/** Ratio on_hand / demand_median (28 d) for notable store x dept pairs. */
const DEPT_RATIO_OVERRIDES: Record<string, number> = {
  'TX_3|HOUSEHOLD_1': 0.32,
  'TX_2|HOUSEHOLD_1': 0.35,
  'TX_1|HOBBIES_1': 0.33,
  'TX_1|HOUSEHOLD_1': 1.9,
  'TX_2|HOBBIES_1': 1.6,
  'TX_3|FOODS_2': 0.45,
  'CA_3|FOODS_3': 0.4,
  'CA_3|HOUSEHOLD_2': 0.5,
  'CA_1|HOUSEHOLD_2': 1.8,
  'CA_2|HOBBIES_2': 0.6,
  'CA_4|HOBBIES_2': 1.7,
  'WI_1|HOUSEHOLD_1': 0.55,
  'WI_2|HOUSEHOLD_1': 1.75,
  'WI_3|FOODS_1': 0.48,
};

const DEPT_RELIABILITY_OVERRIDES: Record<string, Reliability> = {
  'CA_2|HOBBIES_2': 'unreliable',
  'CA_4|HOBBIES_2': 'unreliable',
  'TX_1|HOBBIES_1': 'watch',
  'TX_2|HOBBIES_1': 'watch',
  'CA_3|FOODS_3': 'watch',
  'WI_1|HOUSEHOLD_1': 'watch',
  'WI_2|HOUSEHOLD_1': 'watch',
};

const BASE_DEMAND_PER_ITEM: Record<string, number> = { FOODS: 260, HOBBIES: 70, HOUSEHOLD: 120 };
const ITEMS_PER_DEPT = 8;

function deptItemIds(dept: string): string[] {
  const r = rng(`items-${dept}`);
  const ids = new Set<string>();
  while (ids.size < ITEMS_PER_DEPT) {
    ids.add(`${dept}_${String(1 + Math.floor(r() * 400)).padStart(3, '0')}`);
  }
  return [...ids];
}

/** Items explicitly involved in actions, with forced values per store. */
function forcedItem(store: string, itemId: string): Omit<DeptItem, 'series_id'> | null {
  for (const s of TRANSFER_SPECS) {
    if (s.item_id !== itemId) continue;
    if (s.to === store) {
      const onHand = Math.round((s.days * s.med) / (28 - s.days));
      return {
        item_id: itemId,
        on_hand: onHand,
        demand_median: onHand + s.med,
        demand_q90: onHand + s.q90,
        days_to_stockout: daysToStockout(onHand, onHand + s.med),
        reliability: s.rel,
        kind: 'need',
      };
    }
    if (s.from === store) {
      const demand = Math.round(s.med * 1.2);
      return {
        item_id: itemId,
        on_hand: demand + s.med + Math.round(s.med * 0.7),
        demand_median: demand,
        demand_q90: Math.round(demand * 1.3),
        days_to_stockout: null,
        reliability: s.rel,
        kind: 'surplus',
      };
    }
  }
  for (const s of [...ORDER_SPECS, COMPENSATION_ORDER]) {
    if (s.item_id === itemId && s.store === store && catOfDept(deptOfItem(itemId)) === 'FOODS') {
      const onHand = Math.round(s.med * 0.65);
      return {
        item_id: itemId,
        on_hand: onHand,
        demand_median: onHand + s.med,
        demand_q90: onHand + s.q90,
        days_to_stockout: daysToStockout(onHand, onHand + s.med),
        reliability: s.rel,
        kind: 'need',
      };
    }
  }
  return null;
}

function buildDeptItems(store: string, dept: string): DeptItem[] {
  const key = `${store}|${dept}`;
  const baseRatio = DEPT_RATIO_OVERRIDES[key] ?? 1.0 + rng(`ratio-${key}`)() * 0.35;
  const deptRel = DEPT_RELIABILITY_OVERRIDES[key] ?? 'reliable';
  const cat = catOfDept(dept);
  const ids = deptItemIds(dept);
  // Make sure action items appear in their store/dept.
  for (const s of [...TRANSFER_SPECS, ...ORDER_SPECS, COMPENSATION_ORDER]) {
    const stores = 'from' in s ? [s.from, s.to] : [s.store];
    if (deptOfItem(s.item_id) === dept && stores.includes(store) && !ids.includes(s.item_id)) {
      ids[0] = s.item_id;
      ids.sort();
    }
  }
  return ids.map((itemId) => {
    const series_id = `${itemId}_${store}`;
    const forced = forcedItem(store, itemId);
    if (forced) return { ...forced, series_id };
    const r = rng(`item-${series_id}`);
    const demand = Math.round(BASE_DEMAND_PER_ITEM[cat] * (0.4 + r() * 1.2));
    const ratio = baseRatio * (1 + r() * 0.25);
    const onHand = Math.round(demand * ratio);
    const q90 = Math.round(demand * (1.2 + r() * 0.15));
    const dts = daysToStockout(onHand, demand);
    const kind: DeptItem['kind'] = ratio < 0.9 ? 'need' : ratio > 1.5 ? 'surplus' : 'ok';
    const reliability: Reliability = deptRel === 'reliable' && r() < 0.12 ? 'watch' : deptRel;
    return {
      item_id: itemId,
      series_id,
      on_hand: onHand,
      demand_median: demand,
      demand_q90: q90,
      days_to_stockout: dts,
      reliability,
      kind,
    };
  });
}

const RELIABILITY_RANK: Record<Reliability, number> = { reliable: 0, watch: 1, unreliable: 2 };

function buildDeptSummary(store: string, dept: string): DeptSummary {
  const items = buildDeptItems(store, dept);
  const on_hand = items.reduce((a, i) => a + i.on_hand, 0);
  const demand_median = items.reduce((a, i) => a + i.demand_median, 0);
  const demand_q90 = items.reduce((a, i) => a + i.demand_q90, 0);
  const dts = items.map((i) => i.days_to_stockout).filter((d): d is number => d !== null);
  const worst = items.reduce<Reliability>(
    (w, i) => (RELIABILITY_RANK[i.reliability] > RELIABILITY_RANK[w] ? i.reliability : w),
    'reliable',
  );
  return {
    dept_id: dept,
    cat_id: catOfDept(dept),
    on_hand,
    demand_median,
    demand_q90,
    gap_median: on_hand - demand_median,
    gap_q90: on_hand - demand_q90,
    days_to_stockout: dts.length ? Math.min(...dts) : null,
    reliability: worst,
    n_items_at_risk: items.filter((i) => i.kind === 'need').length,
  };
}

// ---------------------------------------------------------------------------
// Forecast series generator (deterministic per series_id)
// ---------------------------------------------------------------------------

export function generateForecast(
  seriesId: string,
  asOf: string = MOCK_AS_OF,
  horizon: ForecastHorizon = 28,
): ForecastResponse {
  const r = rng(`forecast-${seriesId}-${horizon}`);
  const weekly = horizon === 13;
  const step = weekly ? 7 : 1;
  const nHist = weekly ? 52 : 120;
  const nHor = weekly ? 13 : 28;
  const nBack = weekly ? 4 : 28;
  const cat = seriesId.split('_')[0];
  const unreliable =
    seriesId.startsWith('HOBBIES_2') && (seriesId.endsWith('CA_2') || seriesId.endsWith('CA_4'));

  const dailyLevel = ((BASE_DEMAND_PER_ITEM[cat] ?? 100) / 28) * (0.5 + r() * 1.2);
  const level = dailyLevel * step;
  const trend = (r() - 0.4) * 0.004;
  const weekAmp = weekly ? 0 : 0.25 + r() * 0.2;
  const phase = Math.floor(r() * 7);
  const noise = unreliable ? 0.55 : 0.18 + r() * 0.1;

  const pattern = (t: number) => {
    const season = 1 + weekAmp * Math.sin(((t + phase) / 7) * 2 * Math.PI);
    const yearly = 1 + 0.08 * Math.sin((t * step * 2 * Math.PI) / 365);
    return Math.max(0, level * (1 + trend * t * step) * season * yearly);
  };

  const ts: string[] = [];
  const history: (number | null)[] = [];
  const median: (number | null)[] = [];
  const q10: (number | null)[] = [];
  const q90: (number | null)[] = [];

  for (let t = 0; t < nHist; t++) {
    ts.push(addDays(asOf, (t - nHist + 1) * step));
    const v = pattern(t) * (1 + noise * gaussian(r));
    history.push(Math.max(0, Math.round(v)));
    median.push(null);
    q10.push(null);
    q90.push(null);
  }
  // Connect the fan to the last observed point for a continuous chart.
  median[nHist - 1] = history[nHist - 1];
  q10[nHist - 1] = history[nHist - 1];
  q90[nHist - 1] = history[nHist - 1];

  for (let h = 1; h <= nHor; h++) {
    const t = nHist - 1 + h;
    ts.push(addDays(asOf, h * step));
    const m = pattern(t);
    const spread = m * (unreliable ? 0.6 : 0.22) * Math.sqrt(1 + h / (weekly ? 3 : 7));
    history.push(null);
    median.push(Math.round(m));
    q10.push(Math.max(0, Math.round(m - 1.28 * spread * 0.85)));
    q90.push(Math.round(m + 1.28 * spread));
  }

  const backTs = ts.slice(nHist - nBack, nHist);
  const actual = history.slice(nHist - nBack, nHist) as number[];
  const predicted = backTs.map((_, i) => {
    const t = nHist - nBack + i;
    const bias = unreliable ? 1 + 0.5 * Math.sin(i / 3) : 1 + 0.06 * gaussian(r);
    return Math.max(0, Math.round(pattern(t) * bias));
  });

  return { ts, history, median, q10, q90, backtest: { ts: backTs, actual, predicted } };
}

// ---------------------------------------------------------------------------
// Timeline / agents / trace
// ---------------------------------------------------------------------------

type Phase = 'chain' | 'states' | 'supervisor';

interface AgentDef {
  agent: string;
  step: string;
  phase: Phase;
  offset_ms: number; // from run start
  duration_ms: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  summary: string;
  llm: boolean;
}

const AGENT_DEFS: AgentDef[] = [
  {
    agent: 'forecast_chain',
    step: 'Sélection SQL des séries',
    phase: 'chain',
    offset_ms: 0,
    duration_ms: 1840,
    tokens_in: 0,
    tokens_out: 0,
    cost_usd: 0,
    summary:
      "SELECT series_id, ts, value FROM hackathon.raw_series WHERE state_id IN ('CA','TX','WI') AND ts <= '2016-04-24' — 150 séries (top 50 par État × catégorie)",
    llm: false,
  },
  {
    agent: 'timestral',
    step: 'Appels Timestral (28 j et 13 sem.)',
    phase: 'chain',
    offset_ms: 1840,
    duration_ms: 14200,
    tokens_in: 0,
    tokens_out: 0,
    cost_usd: 0,
    summary: '300 prévisions (150 séries × 2 horizons), quantiles q10 / médiane / q90',
    llm: false,
  },
  {
    agent: 'forecast_chain',
    step: 'Backtest et signaux',
    phase: 'chain',
    offset_ms: 16040,
    duration_ms: 2310,
    tokens_in: 0,
    tokens_out: 0,
    cost_usd: 0,
    summary:
      'Backtest sur les 28 jours avant as_of : MASE 0,82, couverture q10–q90 78 %. 41 besoins, 23 excédents.',
    llm: false,
  },
  {
    agent: 'state_agent_CA',
    step: 'Agent d’État Californie',
    phase: 'states',
    offset_ms: 18350,
    duration_ms: 9420,
    tokens_in: 8210,
    tokens_out: 1340,
    cost_usd: 0.071,
    summary: '2 transferts proposés (dont 1 pas fiable), 1 besoin alimentaire remonté',
    llm: true,
  },
  {
    agent: 'state_agent_TX',
    step: 'Agent d’État Texas',
    phase: 'states',
    offset_ms: 18350,
    duration_ms: 11030,
    tokens_in: 9120,
    tokens_out: 1510,
    cost_usd: 0.083,
    summary: '2 transferts proposés, 1 besoin alimentaire remonté (FOODS_2_197 à TX_3)',
    llm: true,
  },
  {
    agent: 'state_agent_WI',
    step: 'Agent d’État Wisconsin',
    phase: 'states',
    offset_ms: 18350,
    duration_ms: 8760,
    tokens_in: 7480,
    tokens_out: 1190,
    cost_usd: 0.064,
    summary: '1 transfert proposé, 1 besoin alimentaire remonté',
    llm: true,
  },
  {
    agent: 'supervisor',
    step: 'Superviseur',
    phase: 'supervisor',
    offset_ms: 60000,
    duration_ms: 12650,
    tokens_in: 14300,
    tokens_out: 2210,
    cost_usd: 0.142,
    summary: 'Commandes fournisseur pour les besoins non couverts ; aucun transfert alimentaire',
    llm: true,
  },
];

/** Non-LLM infra cost (Timestral, ClickHouse) to land near 0.43 $ total. */
const CHAIN_COST_USD = 0.07;

// ---------------------------------------------------------------------------
// Mock run state
// ---------------------------------------------------------------------------

interface Rerun {
  model: AgentModel;
  started: number;
}

interface MockRunState {
  run: Run;
  trace_id: string;
  phase_started: number; // Date.now() when current status began
  started_at: number; // run start, wall clock
  reruns: Record<string, Rerun>;
  models: Record<string, string>;
}

const runs = new Map<string, MockRunState>();
let latestRunId: string = MOCK_RUN_ID;

function isoAt(base: number, offsetMs: number): string {
  return new Date(base + offsetMs).toISOString();
}

function defModel(d: AgentDef): string {
  if (d.agent === 'timestral') return 'timestral';
  if (!d.llm) return 'clickhouse-sql';
  return 'mistral-large-4';
}

function buildTimeline(st: MockRunState, phases: Phase[]): TimelineStep[] {
  return AGENT_DEFS.filter((d) => phases.includes(d.phase)).map((d) => ({
    step: d.step,
    agent: d.agent,
    started_at: isoAt(st.started_at, d.offset_ms),
    duration_ms: d.duration_ms,
    tokens_in: d.tokens_in,
    tokens_out: d.tokens_out,
    cost_usd: d.cost_usd,
    summary: d.summary,
  }));
}

function computeCost(st: MockRunState): number {
  const llm = st.run.timeline.reduce((a, t) => a + t.cost_usd, 0);
  const rerunExtra = Object.keys(st.reruns).length * 0.02;
  const chain = st.run.timeline.length ? CHAIN_COST_USD : 0;
  return Math.round((llm + chain + rerunExtra) * 1000) / 1000;
}

function buildAlerts(): Alert[] {
  return [
    {
      alert_id: 'alert_tx_household',
      state_id: 'TX',
      store_ids: ['TX_1', 'TX_2', 'TX_3'],
      item_id: null,
      days_to_stockout: 9,
      reliability: 'reliable',
      severity: 'high',
      message: 'Rupture prévue dans 3 magasins du Texas d’ici 9 jours',
    },
    {
      alert_id: 'alert_ca_foods',
      state_id: 'CA',
      store_ids: ['CA_3'],
      item_id: 'FOODS_3_090',
      days_to_stockout: 11,
      reliability: 'watch',
      severity: 'medium',
      message: 'Rupture prévue à CA_3 sur FOODS_3_090 d’ici 11 jours (alimentaire : commande fournisseur)',
    },
    {
      alert_id: 'alert_wi_surplus',
      state_id: 'WI',
      store_ids: ['WI_2'],
      item_id: 'HOUSEHOLD_1_302',
      days_to_stockout: null,
      reliability: 'watch',
      severity: 'low',
      message: 'Surstock à WI_2 sur HOUSEHOLD_1_302 : 1,8 mois de demande en rayon',
    },
  ];
}

function buildStateReports(runId: string): Partial<Record<StateId, StateReport>> {
  const summaries: Record<StateId, string> = {
    CA: 'Californie : deux déséquilibres entre magasins. CA_1 couvre CA_3 sur HOUSEHOLD_2_045. Le transfert HOBBIES_2_087 vers CA_2 repose sur une prévision pas fiable : je reste prudent sur la quantité. Le besoin alimentaire de CA_3 (FOODS_3_090) part au superviseur.',
    TX: 'Texas : rupture prévue dans 3 magasins d’ici 9 jours sur le rayon Maison 1. TX_1 a un excédent net de HOUSEHOLD_1_118 : je propose 310 unités vers TX_3 (420 pour couvrir le q90). Pour HOBBIES_1_234, TX_2 peut dépanner TX_1. Le besoin alimentaire de TX_3 part au superviseur.',
    WI: 'Wisconsin : situation calme. Un transfert de HOUSEHOLD_1_302 de WI_2 (surstock) vers WI_1. Besoin alimentaire à WI_3 remonté au superviseur.',
  };
  const unmet: Record<StateId, StateReport['unmet_needs']> = {
    CA: [{ store_id: 'CA_3', item_id: 'FOODS_3_090', qty_median: 900, qty_q90: 1180 }],
    TX: [{ store_id: 'TX_3', item_id: 'FOODS_2_197', qty_median: 640, qty_q90: 820 }],
    WI: [{ store_id: 'WI_3', item_id: 'FOODS_1_043', qty_median: 380, qty_q90: 520 }],
  };
  const out: Partial<Record<StateId, StateReport>> = {};
  for (const state of STATES) {
    const transfers = TRANSFER_SPECS.filter((t) => stateOfStore(t.from) === state);
    const alerts: StateReport['alerts'] = [];
    for (const store of STORES_BY_STATE[state]) {
      for (const dept of DEPTS) {
        for (const it of buildDeptItems(store, dept)) {
          if (it.kind === 'need' && it.days_to_stockout !== null && it.days_to_stockout <= 14) {
            alerts.push({
              store_id: store,
              item_id: it.item_id,
              days_to_stockout: it.days_to_stockout,
              reliability: it.reliability,
            });
          }
        }
      }
    }
    alerts.sort((a, b) => (a.days_to_stockout ?? 99) - (b.days_to_stockout ?? 99));
    out[state] = {
      state,
      summary: summaries[state],
      alerts: alerts.slice(0, 6),
      transfers: transfers.map((t) => t.id),
      unmet_needs: unmet[state],
    };
  }
  void runId;
  return out;
}

function newRunState(runId: string, asOf: string, startedAt: number): MockRunState {
  return {
    run: {
      run_id: runId,
      status: 'forecasting',
      as_of: asOf,
      alerts: [],
      states: {},
      supervisor: null,
      actions: [],
      timeline: [],
      backtest: null,
      cost_usd: 0,
      langfuse_trace_url: null,
    },
    trace_id: `tr_${runId}`,
    phase_started: Date.now(),
    started_at: startedAt,
    reruns: {},
    models: {},
  };
}

function enterStatePlanning(st: MockRunState) {
  st.run.status = 'state_planning';
  st.run.timeline = buildTimeline(st, ['chain']);
  st.run.backtest = { mase: 0.82, wql: 0.11, coverage_80: 0.78, n_series: 150 };
  st.run.alerts = buildAlerts();
  st.run.langfuse_trace_url = traceUrl(st.trace_id);
  st.phase_started = Date.now();
}

function enterAwaitingState(st: MockRunState) {
  st.run.status = 'awaiting_state_approval';
  st.run.timeline = buildTimeline(st, ['chain', 'states']);
  st.run.states = buildStateReports(st.run.run_id);
  const createdAt = isoAt(st.started_at, 29400);
  st.run.actions = TRANSFER_SPECS.map((s) => makeTransfer(st.run.run_id, s, createdAt));
  st.phase_started = Date.now();
}

function enterSupervising(st: MockRunState) {
  st.run.status = 'supervising';
  st.phase_started = Date.now();
}

function enterAwaitingSupervisor(st: MockRunState) {
  st.run.status = 'awaiting_supervisor_approval';
  st.run.timeline = buildTimeline(st, ['chain', 'states', 'supervisor']);
  const createdAt = new Date().toISOString();
  const refusedTx002 = st.run.actions.some(
    (a) => a.action_id === 'act_tx_002' && a.status === 'rejected',
  );
  const specs = refusedTx002 ? [...ORDER_SPECS, COMPENSATION_ORDER] : ORDER_SPECS;
  const orders = specs.map((s) => makeOrder(st.run.run_id, s, createdAt));
  st.run.actions = [...st.run.actions, ...orders];
  const refused = st.run.actions.filter((a) => a.kind === 'transfer' && a.status === 'rejected');
  st.run.supervisor = {
    summary: `J’ai lu les 3 rapports d’État et les ${
      st.run.actions.filter((a) => a.kind === 'transfer').length
    } transferts décidés. Les besoins alimentaires (CA_3, TX_3, WI_3) ne peuvent pas être transférés : je propose des commandes fournisseur.${
      refusedTx002
        ? ' Le transfert TX_2 → TX_1 ayant été refusé, j’ajoute une commande pour couvrir TX_1.'
        : ''
    }`,
    orders: orders.map((o) => o.action_id),
    notes: refused.length
      ? `${refused.length} transfert(s) refusé(s) pris en compte. Aucun transfert de nourriture (chaîne du froid).`
      : 'Aucun transfert refusé. Aucun transfert de nourriture (chaîne du froid).',
  };
  st.phase_started = Date.now();
}

function enterDone(st: MockRunState) {
  st.run.status = 'done';
  st.run.actions = st.run.actions.map((a) =>
    a.status === 'approved' ? { ...a, status: 'executed_sandbox' } : a,
  ) as Action[];
  st.phase_started = Date.now();
}

/** Advances time-based phases (simulated background task). */
function tick(st: MockRunState) {
  const elapsed = () => Date.now() - st.phase_started;
  if (st.run.status === 'forecasting' && elapsed() >= PHASE_MS.forecasting) enterStatePlanning(st);
  if (st.run.status === 'state_planning' && elapsed() >= PHASE_MS.state_planning)
    enterAwaitingState(st);
  if (st.run.status === 'supervising' && elapsed() >= PHASE_MS.supervising)
    enterAwaitingSupervisor(st);
  st.run.cost_usd = computeCost(st);
}

function seedDemoRun(): MockRunState {
  const startedAt = Date.now() - 5 * 60 * 1000;
  const st = newRunState(MOCK_RUN_ID, MOCK_AS_OF, startedAt);
  enterStatePlanning(st);
  enterAwaitingState(st);
  st.run.cost_usd = computeCost(st);
  return st;
}

function getState(runId: string): MockRunState {
  if (runs.size === 0) runs.set(MOCK_RUN_ID, seedDemoRun());
  const st = runs.get(runId);
  if (!st) throw new MockHttpError(404, `Exécution inconnue : ${runId}`);
  tick(st);
  return st;
}

function findAction(actionId: string): { st: MockRunState; action: Action } {
  if (runs.size === 0) runs.set(MOCK_RUN_ID, seedDemoRun());
  for (const st of runs.values()) {
    tick(st);
    const action = st.run.actions.find((a) => a.action_id === actionId);
    if (action) return { st, action };
  }
  throw new MockHttpError(404, `Action inconnue : ${actionId}`);
}

// ---------------------------------------------------------------------------
// Graph helpers
// ---------------------------------------------------------------------------

function actionToEdge(a: Action): FlowEdge {
  const p = a.payload;
  const dept = deptOfItem(p.item_id);
  const qtyMedian = a.qty_final ?? p.qty_median;
  return {
    id: `edge_${a.action_id}`,
    source: p.kind === 'transfer' ? p.from_store : SUPPLIER_NODE_ID,
    target: p.kind === 'transfer' ? p.to_store : p.store_id,
    kind: a.kind,
    action_id: a.action_id,
    item_id: p.item_id,
    dept_id: dept,
    cat_id: catOfDept(dept),
    qty_median: qtyMedian,
    qty_q90: Math.max(p.qty_q90, qtyMedian),
    reliability: p.reliability,
    status: a.status,
    reason: p.reason,
    proposed_by: p.proposed_by,
  };
}

function storeKpis(store: string, deptFilter?: string) {
  const depts = (deptFilter ? [deptFilter] : DEPTS).map((d) => buildDeptSummary(store, d));
  const dts = depts.map((d) => d.days_to_stockout).filter((d): d is number => d !== null);
  const on_hand = depts.reduce((a, d) => a + d.on_hand, 0);
  const demand_median = depts.reduce((a, d) => a + d.demand_median, 0);
  const demand_q90 = depts.reduce((a, d) => a + d.demand_q90, 0);
  const minDts = dts.length ? Math.min(...dts) : null;
  const n_alerts = depts.filter((d) => d.days_to_stockout !== null && d.days_to_stockout <= 14).length;
  const hasSurplus = depts.some((d) => d.gap_median > d.demand_median * 0.5);
  const status: FlowNode['status'] = n_alerts > 0 ? 'need' : hasSurplus ? 'surplus' : 'ok';
  return {
    kpis: { on_hand, demand_median, demand_q90, days_to_stockout: minDts, n_alerts },
    status,
  };
}

// ---------------------------------------------------------------------------
// Public mock API (same signatures as api.ts)
// ---------------------------------------------------------------------------

export const mockApi = {
  async createRun(body: CreateRunRequest): Promise<CreateRunResponse> {
    await mockLatency();
    if (runs.size === 0) runs.set(MOCK_RUN_ID, seedDemoRun());
    const runId = `run_${body.as_of.replaceAll('-', '')}_${Date.now().toString(36)}`;
    runs.set(runId, newRunState(runId, body.as_of, Date.now()));
    latestRunId = runId;
    return { run_id: runId };
  },

  async getRun(runId: string): Promise<Run> {
    await mockLatency();
    return clone(getState(runId).run);
  },

  /** Mock: returns the most recently created run (the seeded demo run at start), whatever its status. */
  async getLatestRun(): Promise<Run> {
    await mockLatency();
    return clone(getState(latestRunId).run);
  },

  async getForecast(
    runId: string,
    seriesId: string,
    horizon: ForecastHorizon = 28,
  ): Promise<ForecastResponse> {
    await mockLatency();
    const st = getState(runId);
    return generateForecast(seriesId, st.run.as_of, horizon);
  },

  async postDecision(actionId: string, decision: Decision): Promise<Action> {
    await mockLatency();
    const { st, action } = findAction(actionId);
    if (action.status !== 'pending') {
      throw new MockHttpError(409, `Action déjà décidée (${action.status})`);
    }
    const stageOk =
      (action.kind === 'transfer' && st.run.status === 'awaiting_state_approval') ||
      (action.kind === 'order' && st.run.status === 'awaiting_supervisor_approval');
    if (!stageOk) throw new MockHttpError(409, 'Cette action ne peut pas être décidée maintenant');
    if (decision.decision === 'edit' && (decision.qty === undefined || decision.qty <= 0)) {
      throw new MockHttpError(422, 'Quantité requise pour une modification');
    }
    action.status = decision.decision === 'reject' ? 'rejected' : 'approved';
    action.decided_at = new Date().toISOString();
    action.decided_by = decision.by;
    action.qty_final = decision.decision === 'edit' ? Math.round(decision.qty ?? 0) : null;

    const stageActions = st.run.actions.filter((a) => a.kind === action.kind);
    if (stageActions.every((a) => a.status !== 'pending')) {
      if (action.kind === 'transfer') enterSupervising(st);
      else enterDone(st);
    }
    st.run.cost_usd = computeCost(st);
    const updated = st.run.actions.find((a) => a.action_id === actionId);
    return clone(updated ?? action);
  },

  // --- Proposed API extension ---

  async getFlowGraph(
    runId: string,
    filters: { state?: StateId; dept_id?: string } = {},
  ): Promise<FlowGraph> {
    await mockLatency();
    const st = getState(runId);
    const stores = filters.state ? STORES_BY_STATE[filters.state] : STORES;
    const nodes: FlowNode[] = [];
    for (const state of STATES) {
      if (filters.state && filters.state !== state) continue;
      const storeNodes = STORES_BY_STATE[state].map((s) => storeKpis(s, filters.dept_id));
      const sum = (k: 'on_hand' | 'demand_median' | 'demand_q90') =>
        storeNodes.reduce((a, n) => a + n.kpis[k], 0);
      const dts = storeNodes
        .map((n) => n.kpis.days_to_stockout)
        .filter((d): d is number => d !== null);
      const nAlerts = storeNodes.reduce((a, n) => a + n.kpis.n_alerts, 0);
      nodes.push({
        id: `hub_${state}`,
        type: 'state_hub',
        label: STATE_LABELS[state],
        state_id: state,
        kpis: {
          on_hand: sum('on_hand'),
          demand_median: sum('demand_median'),
          demand_q90: sum('demand_q90'),
          days_to_stockout: dts.length ? Math.min(...dts) : null,
          n_alerts: nAlerts,
        },
        status: nAlerts > 0 ? 'need' : 'ok',
      });
    }
    for (const store of stores) {
      const { kpis, status } = storeKpis(store, filters.dept_id);
      nodes.push({
        id: store,
        type: 'store',
        label: store,
        state_id: stateOfStore(store),
        store_id: store,
        kpis,
        status,
      });
    }
    nodes.push({
      id: SUPPLIER_NODE_ID,
      type: 'supplier',
      label: 'Fournisseurs',
      kpis: { on_hand: 0, demand_median: 0, demand_q90: 0, days_to_stockout: null, n_alerts: 0 },
      status: 'ok',
    });
    const storeSet = new Set<string>(stores);
    const edges = st.run.actions
      .map(actionToEdge)
      .filter((e) => storeSet.has(e.target) && (e.source === SUPPLIER_NODE_ID || storeSet.has(e.source)))
      .filter((e) => !filters.dept_id || e.dept_id === filters.dept_id);
    return { nodes, edges };
  },

  async getStoreSummary(
    runId: string,
    storeId: string,
    filters: { dept_id?: string } = {},
  ): Promise<StoreSummary> {
    await mockLatency();
    const st = getState(runId);
    if (!(STORES as string[]).includes(storeId)) {
      throw new MockHttpError(404, `Magasin inconnu : ${storeId}`);
    }
    const depts = (filters.dept_id ? [filters.dept_id] : DEPTS).map((d) =>
      buildDeptSummary(storeId, d),
    );
    const edges = st.run.actions
      .map(actionToEdge)
      .filter((e) => !filters.dept_id || e.dept_id === filters.dept_id);
    return {
      store_id: storeId,
      state_id: stateOfStore(storeId),
      depts,
      incoming: edges.filter((e) => e.target === storeId),
      outgoing: edges.filter((e) => e.source === storeId),
    };
  },

  async getDeptItems(runId: string, storeId: string, deptId: string): Promise<DeptItems> {
    await mockLatency();
    getState(runId);
    if (!(STORES as string[]).includes(storeId) || !(DEPTS as string[]).includes(deptId)) {
      throw new MockHttpError(404, `Rayon inconnu : ${storeId} / ${deptId}`);
    }
    const items = buildDeptItems(storeId, deptId).sort(
      (a, b) => (a.days_to_stockout ?? 999) - (b.days_to_stockout ?? 999),
    );
    return { store_id: storeId, dept_id: deptId, items };
  },

  async getAgentCalls(runId: string): Promise<AgentCall[]> {
    await mockLatency();
    const st = getState(runId);
    return buildAgentCalls(st);
  },

  async rerunAgent(runId: string, agent: string, model: AgentModel): Promise<AgentCall> {
    await mockLatency();
    const st = getState(runId);
    const def = AGENT_DEFS.find((d) => d.agent === agent && d.llm);
    if (!def) throw new MockHttpError(422, `Agent non relançable : ${agent}`);
    st.reruns[agent] = { model, started: Date.now() };
    st.models[agent] = model;
    const call = buildAgentCalls(st).find((c) => c.agent === agent);
    if (!call) throw new MockHttpError(409, 'Cet agent n’a pas encore tourné');
    return call;
  },

  async getTraceGraph(runId: string): Promise<TraceGraph> {
    await mockLatency();
    const st = getState(runId);
    return buildTraceGraph(st);
  },
};

function phasesDone(st: MockRunState): Phase[] {
  const s = st.run.status;
  if (s === 'forecasting') return [];
  if (s === 'state_planning') return ['chain'];
  if (s === 'awaiting_state_approval' || s === 'supervising') return ['chain', 'states'];
  return ['chain', 'states', 'supervisor'];
}

function phaseRunning(st: MockRunState): Phase | null {
  const s = st.run.status;
  if (s === 'forecasting') return 'chain';
  if (s === 'state_planning') return 'states';
  if (s === 'supervising') return 'supervisor';
  return null;
}

function buildAgentCalls(st: MockRunState): AgentCall[] {
  const done = phasesDone(st);
  const running = phaseRunning(st);
  return AGENT_DEFS.map((d) => {
    const rerun = st.reruns[d.agent];
    let status: AgentCall['status'] = done.includes(d.phase)
      ? 'done'
      : running === d.phase
        ? 'running'
        : 'queued';
    let duration = status === 'done' ? d.duration_ms : 0;
    let startedAt = isoAt(st.started_at, d.offset_ms);
    let model = st.models[d.agent] ?? defModel(d);
    let tokensIn = status === 'done' ? d.tokens_in : 0;
    let tokensOut = status === 'done' ? d.tokens_out : 0;
    let cost = status === 'done' ? d.cost_usd : 0;
    if (rerun) {
      const small = rerun.model === 'mistral-small-latest';
      startedAt = new Date(rerun.started).toISOString();
      model = rerun.model;
      if (Date.now() - rerun.started < PHASE_MS.rerun) {
        status = 'running';
        duration = Date.now() - rerun.started;
        tokensIn = 0;
        tokensOut = 0;
        cost = 0;
      } else {
        status = 'done';
        duration = Math.round(d.duration_ms * (small ? 0.55 : 1.05));
        tokensIn = d.tokens_in;
        tokensOut = Math.round(d.tokens_out * (small ? 0.9 : 1.02));
        cost = Math.round(d.cost_usd * (small ? 0.1 : 1.0) * 1000) / 1000;
      }
    }
    return {
      agent: d.agent,
      step: d.step,
      status,
      model,
      started_at: startedAt,
      duration_ms: duration,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cost_usd: cost,
      summary: status === 'done' ? d.summary : status === 'running' ? 'En cours…' : 'En attente',
      langfuse_observation_url: traceUrl(st.trace_id, `obs_${d.agent}_${hashString(d.step) % 10000}`),
    };
  });
}

function buildTraceGraph(st: MockRunState): TraceGraph {
  const tid = st.trace_id;
  const nodes: TraceNode[] = [];
  const add = (n: Omit<TraceNode, 'langfuse_url' | 'status'> & { status?: TraceNode['status'] }) =>
    nodes.push({ status: 'ok', ...n, langfuse_url: traceUrl(tid, n.id) });
  const done = phasesDone(st);
  const actions = st.run.actions;

  add({ id: 'obs_root', parent_id: null, name: `run ${st.run.run_id}`, type: 'span', latency_ms: 0 });

  if (done.includes('chain')) {
    add({ id: 'obs_chain', parent_id: 'obs_root', name: 'forecast_chain', type: 'span', agent: 'forecast_chain', latency_ms: 18350 });
    add({ id: 'obs_sql', parent_id: 'obs_chain', name: 'clickhouse.select_series', type: 'tool', agent: 'forecast_chain', latency_ms: 1840 });
    add({ id: 'obs_timestral', parent_id: 'obs_chain', name: 'timestral.forecast ×300', type: 'span', agent: 'timestral', model: 'timestral', latency_ms: 14200 });
    add({ id: 'obs_backtest', parent_id: 'obs_chain', name: 'backtest + signals', type: 'tool', agent: 'forecast_chain', latency_ms: 2310 });
  }
  if (done.includes('states')) {
    for (const state of STATES) {
      const agent = `state_agent_${state}`;
      const def = AGENT_DEFS.find((d) => d.agent === agent);
      if (!def) continue;
      const span = `obs_${agent}`;
      const model = st.models[agent] ?? 'mistral-large-4';
      add({ id: span, parent_id: 'obs_root', name: agent, type: 'span', agent, latency_ms: def.duration_ms });
      add({ id: `${span}_gen1`, parent_id: span, name: 'mistral.chat (plan)', type: 'generation', agent, model, latency_ms: Math.round(def.duration_ms * 0.35), tokens_in: Math.round(def.tokens_in * 0.45), tokens_out: Math.round(def.tokens_out * 0.4), cost_usd: Math.round(def.cost_usd * 0.45 * 1000) / 1000 });
      add({ id: `${span}_sig`, parent_id: `${span}_gen1`, name: `get_signals(${state}, need)`, type: 'tool', agent, latency_ms: 210 });
      add({ id: `${span}_fc`, parent_id: `${span}_gen1`, name: 'get_forecast(...)', type: 'tool', agent, latency_ms: 180 });
      add({ id: `${span}_gen2`, parent_id: span, name: 'mistral.chat (propose)', type: 'generation', agent, model, latency_ms: Math.round(def.duration_ms * 0.5), tokens_in: Math.round(def.tokens_in * 0.55), tokens_out: Math.round(def.tokens_out * 0.6), cost_usd: Math.round(def.cost_usd * 0.55 * 1000) / 1000 });
      for (const a of actions.filter((x) => x.kind === 'transfer' && x.payload.proposed_by === agent)) {
        add({ id: `${span}_${a.action_id}`, parent_id: `${span}_gen2`, name: `propose_transfer(${a.payload.item_id})`, type: 'tool', agent, latency_ms: 95 });
      }
      add({ id: `${span}_report`, parent_id: `${span}_gen2`, name: 'write_report', type: 'tool', agent, latency_ms: 120 });
    }
  }
  if (done.includes('supervisor')) {
    const def = AGENT_DEFS.find((d) => d.agent === 'supervisor');
    if (def) {
      const model = st.models.supervisor ?? 'mistral-large-4';
      add({ id: 'obs_supervisor', parent_id: 'obs_root', name: 'supervisor', type: 'span', agent: 'supervisor', latency_ms: def.duration_ms });
      add({ id: 'obs_sup_gen', parent_id: 'obs_supervisor', name: 'mistral.chat (arbitrage)', type: 'generation', agent: 'supervisor', model, latency_ms: Math.round(def.duration_ms * 0.85), tokens_in: def.tokens_in, tokens_out: def.tokens_out, cost_usd: def.cost_usd });
      add({ id: 'obs_sup_reports', parent_id: 'obs_sup_gen', name: 'read_state_reports', type: 'tool', agent: 'supervisor', latency_ms: 140 });
      for (const a of actions.filter((x) => x.kind === 'order')) {
        add({ id: `obs_sup_${a.action_id}`, parent_id: 'obs_sup_gen', name: `propose_order(${a.payload.item_id})`, type: 'tool', agent: 'supervisor', latency_ms: 90 });
      }
    }
  }
  const root = nodes[0];
  root.latency_ms = nodes.filter((n) => n.parent_id === 'obs_root').reduce((a, n) => a + n.latency_ms, 0);
  return { trace_id: tid, langfuse_trace_url: traceUrl(tid), nodes };
}

/** Test/demo helper: reset all in-memory state. */
export function resetMock(): void {
  runs.clear();
  latestRunId = MOCK_RUN_ID;
}
