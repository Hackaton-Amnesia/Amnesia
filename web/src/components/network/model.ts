// Pure data layer of the /graphe view: decisions, filters, replay events and shared visuals.
// Both layouts (« Réseau logistique », « Chaîne de décision ») read the same records.

import { agentLabel, formatDuration } from '@/components/agents/format';
import { agentHex } from '@/components/decision-inspector';
import { formatQty } from '@/components/shared/qty-range';
import { IS_MOCK } from '@/lib/api';
import { itemName } from '@/lib/item-names';
import { SUPPLIER_NODE_ID, STATE_LABELS, STATES, stateOfStore, storeLabel } from '@/lib/constants';
import type {
  Action,
  ActionKind,
  ActionStatus,
  AgentCall,
  Alert,
  DecisionKind,
  Reliability,
  Run,
  StateId,
  TimelineStep,
} from '@/lib/types';

export type GraphMode = 'network' | 'chain';

// ---------------------------------------------------------------------------
// Colors (hex: also used by the canvas PNG export and SVG markers)
// ---------------------------------------------------------------------------

export const STATUS_HEX: Record<ActionStatus, string> = {
  pending: '#101013', // l'agent propose à l'encre ; la couleur n'arrive qu'avec la décision humaine
  approved: '#15803d',
  executed_sandbox: '#15803d',
  rejected: '#c4001d',
  superseded: '#a1a1aa',
};
export const REVISED_HEX = '#3f6f9e';
export const REPLACED_HEX = '#b45309';
export const NEUTRAL_HEX = '#8a8a94';
export const NODE_STATUS_HEX = { need: '#c4001d', surplus: '#3f6f9e', ok: '#cfcfc9' } as const;
export const REAL_HEX = '#15803d';
export const STUB_HEX = '#b45309';

export const STATUS_SHORT: Record<ActionStatus, string> = {
  pending: 'en attente',
  approved: 'approuvée',
  executed_sandbox: 'exécutée (bac à sable)',
  rejected: 'refusée',
  superseded: 'remplacée (révisée)',
};

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

export interface DecisionRec {
  id: string;
  action: Action;
  kind: ActionKind;
  agent: string;
  state: StateId;
  /** Network node ids: store id or SUPPLIER_NODE_ID. */
  from: string;
  to: string;
  item: string;
  qtyMed: number;
  qtyQ90: number;
  reliability: Reliability;
  status: ActionStatus;
  stage: 'state' | 'supervisor';
  /** Quantity the human signed (qty_decided / qty_final), null if none. */
  signed: number | null;
  humanDecision: DecisionKind | null;
  /** Position in decision order (created_at, then API order). */
  order: number;
}

function targetStore(a: Action): string {
  return a.kind === 'transfer' ? a.payload.to_store : a.payload.store_id;
}

function humanDecisionOf(a: Action): DecisionKind | null {
  if (a.decision) return a.decision;
  if (a.status === 'pending' || a.status === 'superseded') return null;
  if (a.status === 'rejected') return 'reject';
  return a.qty_final != null && a.qty_final !== a.payload.qty_median ? 'edit' : 'approve';
}

export function buildDecisions(run: Run | undefined): DecisionRec[] {
  if (!run) return [];
  const indexed = run.actions.map((a, i) => ({ a, i }));
  indexed.sort((x, y) => {
    const tx = Date.parse(x.a.created_at) || 0;
    const ty = Date.parse(y.a.created_at) || 0;
    const sx =
      (x.a.stage ?? (x.a.kind === 'transfer' ? 'state' : 'supervisor')) === 'state' ? 0 : 1;
    const sy =
      (y.a.stage ?? (y.a.kind === 'transfer' ? 'state' : 'supervisor')) === 'state' ? 0 : 1;
    return sx - sy || tx - ty || x.i - y.i;
  });
  return indexed.map(({ a }, order) => {
    const to = targetStore(a);
    const state = a.state_id ?? stateOfStore(to);
    const stage = a.stage ?? (a.kind === 'transfer' ? 'state' : 'supervisor');
    return {
      id: a.action_id,
      action: a,
      kind: a.kind,
      agent: a.payload.proposed_by || (stage === 'state' ? `state_agent_${state}` : 'supervisor'),
      state,
      from: a.kind === 'transfer' ? a.payload.from_store : SUPPLIER_NODE_ID,
      to,
      item: a.payload.item_id,
      qtyMed: a.payload.qty_median,
      qtyQ90: Math.max(a.payload.qty_q90, a.payload.qty_median),
      reliability: a.payload.reliability,
      status: a.status,
      stage,
      signed: a.qty_decided ?? a.qty_final ?? null,
      humanDecision: humanDecisionOf(a),
      order,
    };
  });
}

/** "310 · 420" (median · q90) ; "350 ✓" appended when the human signed another quantity. */
export function qtyLabel(d: DecisionRec): string {
  return `${formatQty(d.qtyMed)} · ${formatQty(d.qtyQ90)}`;
}

export function routeLabel(d: DecisionRec): string {
  return `${d.from === SUPPLIER_NODE_ID ? 'Fournisseurs' : storeLabel(d.from)} → ${storeLabel(d.to)}`;
}

/** Rejected transfer -> supervisor order that covers the same need (same item, same store). */
export function replacementPairs(decisions: DecisionRec[]): { transfer: string; order: string }[] {
  const out: { transfer: string; order: string }[] = [];
  for (const t of decisions) {
    if (t.kind !== 'transfer' || t.status !== 'rejected') continue;
    for (const o of decisions) {
      if (o.kind === 'order' && o.item === t.item && o.to === t.to)
        out.push({ transfer: t.id, order: o.id });
    }
  }
  return out;
}

/** Superseded proposal -> revised proposal the agent wrote after a human instruction. */
export function revisionPairs(
  decisions: DecisionRec[],
): { from: string; to: string; instruction: string | null }[] {
  const ids = new Set(decisions.map((d) => d.id));
  return decisions
    .filter((d) => d.action.supersedes && ids.has(d.action.supersedes))
    .map((d) => ({
      from: d.action.supersedes as string,
      to: d.id,
      instruction: d.action.instruction ?? null,
    }));
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export interface Filters {
  agent: string;
  kind: ActionKind | 'all';
  status: ActionStatus | 'all';
  state: StateId | 'all';
  search: string;
  pendingOnly: boolean;
}

export const DEFAULT_FILTERS: Filters = {
  agent: 'all',
  kind: 'all',
  status: 'all',
  state: 'all',
  search: '',
  pendingOnly: false,
};

export function filtersActive(f: Filters): boolean {
  return (
    f.agent !== 'all' ||
    f.kind !== 'all' ||
    f.status !== 'all' ||
    f.state !== 'all' ||
    f.search.trim() !== '' ||
    f.pendingOnly
  );
}

/** `status` is the status displayed right now (replay may show an older one). */
export function matchesFilters(d: DecisionRec, status: ActionStatus, f: Filters): boolean {
  if (f.agent !== 'all' && d.agent !== f.agent) return false;
  if (f.kind !== 'all' && d.kind !== f.kind) return false;
  if (f.status !== 'all') {
    // « Approuvée » includes what was then executed in the sandbox.
    const ok =
      f.status === 'approved'
        ? status === 'approved' || status === 'executed_sandbox'
        : status === f.status;
    if (!ok) return false;
  }
  if (f.state !== 'all' && d.state !== f.state) return false;
  if (f.pendingOnly && status !== 'pending') return false;
  const q = f.search.trim().toLowerCase();
  if (q && !d.item.toLowerCase().includes(q) && !itemName(d.item).toLowerCase().includes(q))
    return false;
  return true;
}

// ---------------------------------------------------------------------------
// Engine stages (real vs stub) — the jury must never mistake placeholder content for real output
// ---------------------------------------------------------------------------

export type StageKind = 'real' | 'stub' | null;

export function stageOf(run: Run | undefined, key: 'forecast' | 'agents'): StageKind {
  const v = run?.stages?.[key];
  if (v === 'real' || v === 'stub') return v;
  if (IS_MOCK || run?.mock) return 'stub';
  return null;
}

// ---------------------------------------------------------------------------
// Timeline helpers
// ---------------------------------------------------------------------------

export interface AgentStats {
  duration_ms: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  model?: string;
  running?: boolean;
  summary?: string;
}

export function statsFor(
  agent: string,
  timeline: TimelineStep[],
  calls: AgentCall[] | undefined,
): AgentStats | null {
  const fromCalls = (calls ?? []).filter((c) => c.agent === agent);
  const steps = timeline.filter((s) => s.agent === agent);
  const src = fromCalls.length ? fromCalls : steps;
  if (!src.length) return null;
  return {
    duration_ms: src.reduce((a, s) => a + (s.duration_ms ?? 0), 0),
    tokens_in: src.reduce((a, s) => a + (s.tokens_in ?? 0), 0),
    tokens_out: src.reduce((a, s) => a + (s.tokens_out ?? 0), 0),
    cost_usd: src.reduce((a, s) => a + (s.cost_usd ?? 0), 0),
    model: fromCalls.find((c) => c.model)?.model,
    running:
      fromCalls.some((c) => c.status === 'running') || steps.some((s) => s.status === 'running'),
    summary: src[src.length - 1]?.summary,
  };
}

export function chainStats(
  timeline: TimelineStep[],
  calls: AgentCall[] | undefined,
): AgentStats | null {
  const agents = ['forecast_chain', 'forecast_pipeline', 'timestral'];
  const parts = agents.map((a) => statsFor(a, timeline, calls)).filter((x): x is AgentStats => !!x);
  if (!parts.length) return null;
  return {
    duration_ms: parts.reduce((a, s) => a + s.duration_ms, 0),
    tokens_in: 0,
    tokens_out: 0,
    cost_usd: parts.reduce((a, s) => a + s.cost_usd, 0),
    running: parts.some((p) => p.running),
  };
}

/** Human checkpoints in the backend timeline (agent: 'human'), first = state, second = supervisor. */
export function humanSteps(timeline: TimelineStep[]): {
  state?: TimelineStep;
  supervisor?: TimelineStep;
} {
  const hs = timeline.filter((s) => s.agent === 'human');
  const sup = hs.find((s) => /superv|commande|order|national/i.test(s.step));
  const st = hs.find((s) => s !== sup);
  return { state: st, supervisor: sup ?? (hs.length > 1 ? hs[1] : undefined) };
}

export function stateAgentOrder(run: Run, decisions: DecisionRec[]): StateId[] {
  const seen: StateId[] = [];
  const steps = [...run.timeline].sort(
    (a, b) => (Date.parse(a.started_at) || 0) - (Date.parse(b.started_at) || 0),
  );
  for (const s of steps) {
    const m = /^state_agent_(CA|TX|WI)$/.exec(s.agent);
    if (m && !seen.includes(m[1] as StateId)) seen.push(m[1] as StateId);
  }
  for (const st of STATES) {
    if (
      !seen.includes(st) &&
      (run.states[st] || decisions.some((d) => d.stage === 'state' && d.state === st))
    )
      seen.push(st);
  }
  return seen;
}

// ---------------------------------------------------------------------------
// Signals (chain mode)
// ---------------------------------------------------------------------------

export interface SignalRec {
  id: string;
  state: StateId;
  stores: string[];
  item: string | null;
  days: number | null;
  severity: Alert['severity'];
  reliability: Reliability;
  message: string;
  seriesIds: string[];
}

export function buildSignals(run: Run | undefined): SignalRec[] {
  if (!run) return [];
  if (run.alerts.length) {
    return run.alerts.map((a, i) => ({
      id: `sig_${a.alert_id || i}`,
      state: a.state_id,
      stores: a.store_ids,
      item: a.item_id ?? null,
      days: a.days_to_stockout,
      severity: a.severity,
      reliability: a.reliability,
      message: a.message,
      seriesIds: a.series_ids ?? [],
    }));
  }
  // Fallback: one signal group per state from the state reports.
  const out: SignalRec[] = [];
  for (const st of STATES) {
    const rep = run.states[st];
    if (!rep?.alerts.length) continue;
    const days = rep.alerts.map((a) => a.days_to_stockout).filter((d): d is number => d !== null);
    const min = days.length ? Math.min(...days) : null;
    const stores = [...new Set(rep.alerts.map((a) => a.store_id))];
    out.push({
      id: `sig_${st}`,
      state: st,
      stores,
      item: null,
      days: min,
      severity: min !== null && min <= 9 ? 'high' : min !== null && min <= 14 ? 'medium' : 'low',
      reliability: 'watch',
      message: `${rep.alerts.length} alerte(s) en ${STATE_LABELS[st]}`,
      seriesIds: rep.alerts.map((a) => `${a.item_id}_${a.store_id}`),
    });
  }
  return out;
}

/** Signal -> decision it triggered (item / store match). */
export function signalMatches(sig: SignalRec, d: DecisionRec): boolean {
  if (sig.state !== d.state) return false;
  if (sig.stores.length && !sig.stores.includes(d.to)) return false;
  if (sig.item) return sig.item === d.item;
  if (sig.seriesIds.length) return sig.seriesIds.some((s) => s.startsWith(`${d.item}_`));
  return d.kind === 'transfer';
}

// ---------------------------------------------------------------------------
// Replay: the run told as a sequence of events (who decided what, in order)
// ---------------------------------------------------------------------------

export interface ReplayEvent {
  id: string;
  actor: string;
  text: string;
  /** Chain-mode node ids revealed by this event. */
  reveal: string[];
  /** Action status set by this event. */
  set?: { actionId: string; status: ActionStatus };
}

export interface ReplayFrame {
  /** null = everything (no replay). */
  revealed: Set<string> | null;
  statuses: Map<string, ActionStatus>;
  focusActionId: string | null;
  focusNodeId: string | null;
  caption: string | null;
}

export const CHAIN_IDS = {
  chain: 'chain',
  human1: 'human1',
  supervisor: 'supervisor',
  human2: 'human2',
  sandbox: 'sandbox',
  agent: (s: StateId) => `agent_${s}`,
  decision: (id: string) => `dec_${id}`,
} as const;

function decidedText(who: string, d: DecisionRec): string {
  const what = `${d.kind === 'transfer' ? 'transfert' : 'commande'} ${itemName(d.item)} ${routeLabel(d)}`;
  if (d.humanDecision === 'reject' || d.status === 'rejected') return `${who} refuse le ${what}`;
  if (d.humanDecision === 'edit' && d.signed != null)
    return `${who} modifie et signe ${formatQty(d.signed)} u. : ${what} (agent : ${qtyLabel(d)})`;
  return `${who} approuve le ${what}${d.signed != null ? ` (${formatQty(d.signed)} u. signées)` : ''}`;
}

export function buildReplay(
  run: Run | undefined,
  decisions: DecisionRec[],
  signals: SignalRec[],
): ReplayEvent[] {
  if (!run) return [];
  const ev: ReplayEvent[] = [];
  ev.push({
    id: 'ev_chain',
    actor: 'forecast_chain',
    text: `Chaîne de prévision : SQL → Timestral → backtest → ${signals.length} groupe(s) de signaux`,
    reveal: [CHAIN_IDS.chain, ...signals.map((s) => s.id)],
  });
  const transfers = decisions.filter((d) => d.stage === 'state');
  const orders = decisions.filter((d) => d.stage === 'supervisor');
  // Revised proposals (written after a human instruction) appear after the revision request.
  const roots = (list: DecisionRec[]) => list.filter((d) => !d.action.supersedes);
  const childOf = (d: DecisionRec) => decisions.find((x) => x.action.supersedes === d.id);
  const kindWord = (d: DecisionRec) => (d.kind === 'transfer' ? 'transfert' : 'commande');
  const proposal = (d: DecisionRec, verb = 'propose'): ReplayEvent => ({
    id: `ev_prop_${d.id}`,
    actor: d.agent,
    text: `${agentLabel(d.agent)} ${verb} : ${kindWord(d)} ${itemName(d.item)} ${routeLabel(d)} (${qtyLabel(d)})`,
    reveal: [CHAIN_IDS.decision(d.id)],
    set: { actionId: d.id, status: 'pending' },
  });
  const byDecided = (a: DecisionRec, b: DecisionRec) =>
    (Date.parse(a.action.decided_at ?? '') || Infinity) -
      (Date.parse(b.action.decided_at ?? '') || Infinity) || a.order - b.order;
  /** Human decision on d, then (if steered) the agent's revision and its own decision. */
  const decide = (who: string, d: DecisionRec, depth = 0) => {
    if (d.status === 'pending' || depth > 8) return;
    if (d.status === 'superseded') {
      const child = childOf(d);
      ev.push({
        id: `ev_rev_${d.id}`,
        actor: 'human',
        text: `${who} demande une révision du ${kindWord(d)} ${itemName(d.item)}${
          child?.action.instruction ? ` : « ${child.action.instruction} »` : ''
        }`,
        reveal: [],
        set: { actionId: d.id, status: 'superseded' },
      });
      if (child) {
        ev.push(proposal(child, 'révise sa proposition'));
        decide(who, child, depth + 1);
      }
      return;
    }
    ev.push({
      id: `ev_dec_${d.id}`,
      actor: 'human',
      text: decidedText(who, d),
      reveal: [],
      set: { actionId: d.id, status: d.status === 'rejected' ? 'rejected' : 'approved' },
    });
  };

  for (const st of stateAgentOrder(run, decisions)) {
    const agent = `state_agent_${st}`;
    const mine = roots(transfers).filter((d) => d.state === st);
    ev.push({
      id: `ev_agent_${st}`,
      actor: agent,
      text: `${agentLabel(agent)} lit ses signaux : ${mine.length} transfert(s) proposé(s)`,
      reveal: [CHAIN_IDS.agent(st)],
    });
    for (const d of mine) ev.push(proposal(d));
  }
  const hs = humanSteps(run.timeline);
  if (transfers.length) {
    ev.push({
      id: 'ev_human1',
      actor: 'human',
      text: `Humain n°1 (responsable d’État) examine ${roots(transfers).length} transfert(s)${
        hs.state?.duration_ms ? ` — ${formatDuration(hs.state.duration_ms)}` : ''
      }`,
      reveal: [CHAIN_IDS.human1],
    });
  }
  for (const d of roots(transfers).sort(byDecided)) decide('Humain n°1', d);
  if (orders.length || run.supervisor) {
    ev.push({
      id: 'ev_sup',
      actor: 'supervisor',
      text: `Superviseur : lit les 3 rapports et les transferts décidés, propose ${roots(orders).length} commande(s)`,
      reveal: [CHAIN_IDS.supervisor],
    });
    const replaced = new Set(replacementPairs(decisions).map((p) => p.order));
    for (const d of roots(orders)) {
      const e = proposal(d);
      if (replaced.has(d.id)) e.text += ' — reprend un transfert refusé';
      ev.push(e);
    }
  }
  if (orders.length) {
    ev.push({
      id: 'ev_human2',
      actor: 'human',
      text: `Humain n°2 (responsable national) examine ${roots(orders).length} commande(s)${
        hs.supervisor?.duration_ms ? ` — ${formatDuration(hs.supervisor.duration_ms)}` : ''
      }`,
      reveal: [CHAIN_IDS.human2],
    });
    for (const d of roots(orders).sort(byDecided)) decide('Humain n°2', d);
  }
  const executed = decisions.filter((d) => d.status === 'executed_sandbox');
  if (executed.length) {
    ev.push({
      id: 'ev_sandbox',
      actor: 'sandbox',
      text: `Bac à sable : ${executed.length} action(s) approuvée(s) « exécutées » sans rien toucher de réel`,
      reveal: [CHAIN_IDS.sandbox],
    });
    for (const d of executed) {
      ev.push({
        id: `ev_exec_${d.id}`,
        actor: 'sandbox',
        text: `Exécutée dans le bac à sable : ${d.kind === 'transfer' ? 'transfert' : 'commande'} ${itemName(d.item)} ${routeLabel(d)}`,
        reveal: [],
        set: { actionId: d.id, status: 'executed_sandbox' },
      });
    }
  }
  return ev;
}

export function frameAt(events: ReplayEvent[], step: number | null): ReplayFrame {
  if (step === null || step >= events.length) {
    return {
      revealed: null,
      statuses: new Map(),
      focusActionId: null,
      focusNodeId: null,
      caption: null,
    };
  }
  const revealed = new Set<string>();
  const statuses = new Map<string, ActionStatus>();
  let focusActionId: string | null = null;
  let focusNodeId: string | null = null;
  for (let i = 0; i < step; i++) {
    const e = events[i];
    e.reveal.forEach((id) => revealed.add(id));
    if (e.set) statuses.set(e.set.actionId, e.set.status);
  }
  const last = step > 0 ? events[step - 1] : null;
  if (last) {
    focusActionId = last.set?.actionId ?? null;
    focusNodeId = last.reveal[0] ?? null;
  }
  return {
    revealed,
    statuses,
    focusActionId,
    focusNodeId,
    caption: last ? last.text : 'Début de l’exécution',
  };
}

/** Status shown for a decision in the current frame, or null when not yet proposed. */
export function frameStatus(frame: ReplayFrame, d: DecisionRec): ActionStatus | null {
  if (!frame.revealed) return d.status;
  return frame.statuses.get(d.id) ?? null;
}

export { agentHex };
