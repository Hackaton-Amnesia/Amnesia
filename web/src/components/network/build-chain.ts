// « Chaîne de décision »: the agent hierarchy as a directed graph, left → right.
// Chaîne de prévision → signaux → agents d'État → transferts → Humain n°1 → Superviseur →
// commandes → Humain n°2 → Bac à sable.

import { agentLabel, formatCost, formatDuration, formatInt } from '@/components/agents/format';
import { formatQty } from '@/components/shared/qty-range';
import { RUN_STATUS_LABELS, STATE_LABELS, STATES, storeLabel } from '@/lib/constants';
import { shortItemName } from '@/components/decisions';
import { withItemNames } from '@/lib/item-names';
import type { AgentCall, ActionStatus, Run, StateId } from '@/lib/types';

import type { GraphSpec, SpecEdge, SpecNode } from './graph-types';
import { mean, pack, type XY } from './layout';
import {
  CHAIN_IDS,
  NEUTRAL_HEX,
  REPLACED_HEX,
  REVISED_HEX,
  STATUS_HEX,
  STATUS_SHORT,
  chainStats,
  frameStatus,
  humanSteps,
  matchesFilters,
  replacementPairs,
  revisionPairs,
  signalMatches,
  stageOf,
  stateAgentOrder,
  statsFor,
  type AgentStats,
  type DecisionRec,
  type Filters,
  type ReplayFrame,
  type SignalRec,
} from './model';

const COL = {
  chain: 0,
  sig: 300,
  agent: 620,
  trans: 940,
  h1: 1380,
  sup: 1700,
  ord: 2020,
  h2: 2460,
  sandbox: 2780,
};
const ROW = 150;
const STATE_GAP = 70;

export function chainLayoutKey(
  decisions: DecisionRec[],
  signals: SignalRec[],
  states: StateId[],
): string {
  return `${decisions.map((d) => `${d.id}:${d.stage}:${d.state}`).join(',')}|${signals
    .map((s) => s.id)
    .join(',')}|${states.join(',')}|${replacementPairs(decisions)
    .map((p) => p.order)
    .join(',')}`;
}

export function computeChainLayout(
  decisions: DecisionRec[],
  signals: SignalRec[],
  states: StateId[],
): Map<string, XY> {
  const pos = new Map<string, XY>();
  const transfers = decisions.filter((d) => d.stage === 'state');
  const orders = decisions.filter((d) => d.stage === 'supervisor');

  // Transfers: grouped by state (CA, TX, WI), stacked.
  let y = 0;
  const agentY = new Map<StateId, number>();
  const orderedStates = STATES.filter((s) => states.includes(s));
  for (const st of orderedStates) {
    const mine = transfers.filter((d) => d.state === st);
    const ys: number[] = [];
    for (const d of mine) {
      pos.set(CHAIN_IDS.decision(d.id), { x: COL.trans, y });
      ys.push(y);
      y += ROW;
    }
    agentY.set(st, ys.length ? mean(ys) : y);
    if (!ys.length) y += ROW;
    y += STATE_GAP;
  }
  const agentPacked = pack(
    orderedStates.map((s) => ({ id: s, y: agentY.get(s) ?? 0 })),
    150,
  );
  for (const st of orderedStates)
    pos.set(CHAIN_IDS.agent(st), { x: COL.agent, y: agentPacked.get(st) ?? 0 });

  const sigPacked = pack(
    signals.map((s) => ({
      id: s.id,
      y: agentPacked.get(s.state) ?? mean([...agentPacked.values()]),
    })),
    ROW,
  );
  for (const s of signals) pos.set(s.id, { x: COL.sig, y: sigPacked.get(s.id) ?? 0 });

  const replaced = new Map(replacementPairs(decisions).map((p) => [p.order, p.transfer]));
  const ordPacked = pack(
    orders.map((o) => {
      const t = replaced.get(o.id);
      const ty = t ? pos.get(CHAIN_IDS.decision(t))?.y : undefined;
      return { id: o.id, y: ty ?? agentPacked.get(o.state) ?? 0 };
    }),
    ROW,
  );
  for (const o of orders)
    pos.set(CHAIN_IDS.decision(o.id), { x: COL.ord, y: ordPacked.get(o.id) ?? 0 });

  const tYs = transfers.map((d) => pos.get(CHAIN_IDS.decision(d.id))?.y ?? 0);
  const oYs = orders.map((d) => pos.get(CHAIN_IDS.decision(d.id))?.y ?? 0);
  const aYs = [...agentPacked.values()];
  const h1 = mean(tYs, mean(aYs));
  const h2 = mean(oYs, h1);
  pos.set(CHAIN_IDS.chain, { x: COL.chain, y: mean([...sigPacked.values()], mean(aYs)) });
  pos.set(CHAIN_IDS.human1, { x: COL.h1, y: h1 });
  pos.set(CHAIN_IDS.supervisor, { x: COL.sup, y: mean([h1, h2]) });
  pos.set(CHAIN_IDS.human2, { x: COL.h2, y: h2 });
  pos.set(CHAIN_IDS.sandbox, { x: COL.sandbox, y: mean([h1, h2]) });
  return pos;
}

function statsLine(s: AgentStats | null): string[] {
  if (!s || (!s.duration_ms && !s.tokens_in && !s.tokens_out && !s.running))
    return ['pas encore lancé'];
  const tok =
    s.tokens_in || s.tokens_out ? `${formatInt(s.tokens_in + s.tokens_out)} tokens` : null;
  return [
    [tok, formatCost(s.cost_usd)].filter(Boolean).join(' · '),
    `${s.running ? 'en cours · ' : ''}${formatDuration(s.duration_ms)}`,
  ];
}

function humanSub(
  list: DecisionRec[],
  statusOf: (d: DecisionRec) => ActionStatus | null,
): string[] {
  const st = list.map(statusOf).filter((s): s is ActionStatus => s !== null);
  const ok = st.filter((s) => s === 'approved' || s === 'executed_sandbox').length;
  const ko = st.filter((s) => s === 'rejected').length;
  const wait = st.filter((s) => s === 'pending').length;
  const rev = st.filter((s) => s === 'superseded').length;
  return [`${ok} ✓ · ${ko} ✗ · ${wait} en attente${rev ? ` · ${rev} révisée(s)` : ''}`];
}

export function buildChain(args: {
  run: Run;
  decisions: DecisionRec[];
  signals: SignalRec[];
  calls: AgentCall[] | undefined;
  frame: ReplayFrame;
  filters: Filters;
  layout: Map<string, XY>;
}): GraphSpec {
  const { run, decisions, signals, calls, frame, filters, layout } = args;
  const at = (id: string) => layout.get(id) ?? { x: 0, y: 0 };
  const revealed = (id: string) => !frame.revealed || frame.revealed.has(id);
  const stateOk = (s: StateId) => filters.state === 'all' || filters.state === s;
  const statusOf = (d: DecisionRec) => frameStatus(frame, d);
  const forecastStage = stageOf(run, 'forecast');
  const agentStage = stageOf(run, 'agents');
  const hs = humanSteps(run.timeline);
  const nodes: SpecNode[] = [];
  const edges: SpecEdge[] = [];

  // --- Chaîne de prévision ---
  const cs = chainStats(run.timeline, calls);
  if (revealed(CHAIN_IDS.chain)) {
    nodes.push({
      id: CHAIN_IDS.chain,
      ...at(CHAIN_IDS.chain),
      data: {
        entity: {
          type: 'step',
          title: 'Chaîne de prévision (code, pas un agent)',
          lines: ['SQL ClickHouse → Timestral → backtest → signaux', ...statsLine(cs)],
        },
        tooltip:
          'Du code : SQL ClickHouse → Timestral → backtest → signaux par magasin et catégorie',
        visual: {
          r: 54,
          fill: '#334155',
          ring: '#94a3b8',
          ringWidth: 2,
          icon: 'cpu',
          textColor: '#fff',
          caption: 'Chaîne de prévision',
          sub: ['code · SQL → Timestral', cs ? formatDuration(cs.duration_ms) : 'en attente'],
          stage: forecastStage,
        },
      },
    });
  }

  // --- Signaux ---
  const visibleSignals = signals.filter(
    (s) =>
      revealed(s.id) &&
      stateOk(s.state) &&
      (!filters.search.trim() ||
        (s.item ?? '').toLowerCase().includes(filters.search.trim().toLowerCase()) ||
        !s.item),
  );
  for (const s of visibleSignals) {
    const need = s.days !== null;
    const hex = need ? '#b45309' : '#64748b';
    nodes.push({
      id: s.id,
      ...at(s.id),
      data: {
        entity: { type: 'signal', signal: s },
        tooltip: withItemNames(s.message),
        visual: {
          r: s.severity === 'high' ? 40 : s.severity === 'medium' ? 34 : 30,
          fill: `${hex}1a`,
          ring: hex,
          ringWidth: 2,
          text: need ? `${s.days} j` : '+',
          textColor: need ? '#b91c1c' : '#0e7490',
          caption: s.item ? shortItemName(s.item) : `${s.stores.length} magasin(s) ${s.state}`,
          captionSmall: s.item ?? undefined,
          sub: [need ? 'signal de rupture' : 'signal d’excédent'],
          dashedRing: s.reliability !== 'reliable',
        },
      },
    });
    edges.push({
      id: `e_chain_${s.id}`,
      source: CHAIN_IDS.chain,
      target: s.id,
      data: { color: NEUTRAL_HEX, width: 3, opacity: 0.8, curvature: 0, arrow: true },
    });
  }

  // --- Agents d'État ---
  const states = stateAgentOrder(run, decisions).filter(stateOk);
  for (const st of states) {
    const id = CHAIN_IDS.agent(st);
    const agent = `state_agent_${st}`;
    if (
      !revealed(id) ||
      (filters.agent !== 'all' && filters.agent !== agent && filters.agent !== 'supervisor')
    )
      continue;
    const stats = statsFor(agent, run.timeline, calls);
    nodes.push({
      id,
      ...at(id),
      data: {
        entity: { type: 'agent', agent, stats },
        tooltip: withItemNames(run.states[st]?.summary ?? stats?.summary ?? agentLabel(agent)),
        visual: {
          r: 50,
          fill: '#334155',
          ring: '#33415533',
          ringWidth: 3,
          text: st,
          textColor: '#fff',
          icon: 'bot',
          caption: `Agent ${STATE_LABELS[st]}`,
          sub: statsLine(stats),
          agent,
          stage: agentStage,
          pulse: !!stats?.running,
        },
      },
    });
    const mySignals = visibleSignals.filter((s) => s.state === st);
    for (const s of mySignals) {
      edges.push({
        id: `e_${s.id}_${id}`,
        source: s.id,
        target: id,
        data: { color: NEUTRAL_HEX, width: 1.5, opacity: 0.6, curvature: 0, arrow: true },
      });
    }
    if (!mySignals.length && revealed(CHAIN_IDS.chain)) {
      edges.push({
        id: `e_chain_${id}`,
        source: CHAIN_IDS.chain,
        target: id,
        data: { color: NEUTRAL_HEX, width: 2.5, opacity: 0.6, curvature: 0, arrow: true },
      });
    }
  }

  // --- Décisions ---
  const maxQ = Math.max(1, ...decisions.map((d) => d.qtyQ90));
  const visibleDecisions = decisions.filter((d) => {
    const s = statusOf(d);
    return s !== null && matchesFilters(d, s, filters);
  });
  const nodeIds = new Set(nodes.map((n) => n.id));
  for (const d of visibleDecisions) {
    const status = statusOf(d) as ActionStatus;
    const id = CHAIN_IDS.decision(d.id);
    const color = STATUS_HEX[status];
    const decided =
      status === 'pending'
        ? 'en attente de l’humain'
        : status === 'superseded'
          ? 'remplacée sur consigne de l’humain'
          : status === 'rejected'
            ? 'refusée par l’humain'
            : d.signed != null
              ? `${STATUS_SHORT[status]} · ${formatQty(d.signed)} signées`
              : STATUS_SHORT[status];
    nodes.push({
      id,
      ...at(id),
      data: {
        entity: { type: 'decision', actionId: d.id },
        visual: {
          r: Math.round(24 + 16 * Math.sqrt(d.qtyQ90 / maxQ)),
          fill: color,
          ring: `${color}44`,
          ringWidth: 2,
          text: formatQty(d.qtyMed),
          textSmall: `q90 ${formatQty(d.qtyQ90)}`,
          textColor: '#fff',
          caption: shortItemName(d.item),
          captionSmall: d.item,
          sub: [
            d.kind === 'transfer'
              ? `${storeLabel(d.from)} → ${storeLabel(d.to)}`
              : `→ ${storeLabel(d.to)}`,
            decided,
          ],
          captionSide: 'right',
          pulse: status === 'pending',
          dashedRing: d.reliability !== 'reliable',
        },
      },
    });
    nodeIds.add(id);
    const agentNode = d.stage === 'state' ? CHAIN_IDS.agent(d.state) : CHAIN_IDS.supervisor;
    edges.push({
      id: `e_prop_${d.id}`,
      source: agentNode,
      target: id,
      data: { color: NEUTRAL_HEX, width: 1.5, opacity: 0.6, curvature: 0, arrow: true },
    });
    for (const s of visibleSignals) {
      if (!signalMatches(s, d)) continue;
      edges.push({
        id: `e_cause_${s.id}_${d.id}`,
        source: s.id,
        target: id,
        data: {
          color: '#94a3b8',
          width: 1.5,
          dash: '3 5',
          opacity: 0.55,
          curvature: d.stage === 'state' ? -0.12 : -0.18,
          arrow: true,
          special: 'cause',
        },
      });
    }
    const human = d.stage === 'state' ? CHAIN_IDS.human1 : CHAIN_IDS.human2;
    edges.push({
      id: `e_human_${d.id}`,
      source: id,
      target: human,
      data: {
        color,
        width: status === 'rejected' || status === 'superseded' ? 2 : 3,
        dash: status === 'rejected' || status === 'superseded' ? '1 7' : undefined,
        flowing: status === 'pending',
        opacity: status === 'rejected' || status === 'superseded' ? 0.55 : 0.9,
        curvature: 0,
        arrow: true,
        actionId: d.id,
      },
    });
  }

  // « repris en commande »: rejected transfer -> supervisor order that replaced it.
  for (const p of replacementPairs(decisions)) {
    const a = CHAIN_IDS.decision(p.transfer);
    const b = CHAIN_IDS.decision(p.order);
    if (!nodeIds.has(a) || !nodeIds.has(b)) continue;
    const t = decisions.find((d) => d.id === p.transfer);
    if (t && statusOf(t) !== 'rejected') continue;
    edges.push({
      id: `e_repl_${p.transfer}_${p.order}`,
      source: a,
      target: b,
      data: {
        color: REPLACED_HEX,
        width: 4,
        dash: '10 6',
        opacity: 1,
        curvature: 0.32,
        arrow: true,
        label: 'repris en commande',
        special: 'replaced',
        actionId: p.order,
      },
    });
  }

  // « révisée sur consigne »: superseded proposal -> revised proposal (human steering).
  for (const p of revisionPairs(decisions)) {
    const a = CHAIN_IDS.decision(p.from);
    const b = CHAIN_IDS.decision(p.to);
    if (!nodeIds.has(a) || !nodeIds.has(b)) continue;
    edges.push({
      id: `e_rev_${p.from}_${p.to}`,
      source: a,
      target: b,
      data: {
        color: REVISED_HEX,
        width: 3,
        dash: '8 5',
        opacity: 1,
        curvature: 0.5,
        arrow: true,
        label: 'révisée sur consigne',
        special: 'replaced',
        actionId: p.to,
      },
    });
  }

  // --- Humains, superviseur, bac à sable ---
  const transfers = decisions.filter((d) => d.stage === 'state');
  const orders = decisions.filter((d) => d.stage === 'supervisor');
  const waitingStep = (s?: { status?: string; duration_ms: number }) =>
    s
      ? s.status === 'waiting_human'
        ? 'en attente de signature'
        : `a décidé en ${formatDuration(s.duration_ms)}`
      : null;

  if (revealed(CHAIN_IDS.human1) || !frame.revealed) {
    const wait = run.status === 'awaiting_state_approval';
    nodes.push({
      id: CHAIN_IDS.human1,
      ...at(CHAIN_IDS.human1),
      data: {
        entity: {
          type: 'step',
          title: 'Humain n°1 — responsable d’État',
          lines: [
            'Approuve, modifie ou refuse chaque transfert.',
            ...humanSub(transfers, statusOf),
          ],
        },
        tooltip: 'Arrêt humain n°1 : le responsable d’État signe chaque transfert',
        visual: {
          r: 50,
          fill: '#0f172a',
          ring: wait ? '#7c3aed' : '#cbd5e1',
          ringWidth: wait ? 3 : 2,
          icon: 'user',
          textColor: '#fff',
          caption: 'Humain n°1',
          captionSmall: 'responsable d’État',
          sub: [...humanSub(transfers, statusOf), waitingStep(hs.state) ?? ''].filter(Boolean),
          pulse: wait,
        },
      },
    });
  }

  const supRevealed = revealed(CHAIN_IDS.supervisor);
  if (
    supRevealed &&
    (filters.agent === 'all' ||
      filters.agent === 'supervisor' ||
      filters.agent.startsWith('state_agent'))
  ) {
    const stats = statsFor('supervisor', run.timeline, calls);
    nodes.push({
      id: CHAIN_IDS.supervisor,
      ...at(CHAIN_IDS.supervisor),
      data: {
        entity: { type: 'agent', agent: 'supervisor', stats },
        tooltip:
          withItemNames(run.supervisor?.summary ?? '') ||
          'Superviseur : arbitre les commandes fournisseur',
        visual: {
          r: 54,
          fill: '#334155',
          ring: '#33415533',
          ringWidth: 2,
          icon: 'crown',
          textColor: '#fff',
          caption: 'Superviseur',
          sub: statsLine(stats),
          agent: 'supervisor',
          stage: agentStage,
          pulse: !!stats?.running || run.status === 'supervising',
        },
      },
    });
    if (nodes.some((n) => n.id === CHAIN_IDS.human1)) {
      edges.push({
        id: 'e_h1_sup',
        source: CHAIN_IDS.human1,
        target: CHAIN_IDS.supervisor,
        data: {
          color: NEUTRAL_HEX,
          width: 4,
          opacity: 0.8,
          curvature: 0,
          arrow: true,
        },
      });
    }
  }

  if (revealed(CHAIN_IDS.human2) || !frame.revealed) {
    const wait = run.status === 'awaiting_supervisor_approval';
    nodes.push({
      id: CHAIN_IDS.human2,
      ...at(CHAIN_IDS.human2),
      data: {
        entity: {
          type: 'step',
          title: 'Humain n°2 — responsable national',
          lines: [
            'Approuve, modifie ou refuse chaque commande fournisseur.',
            ...humanSub(orders, statusOf),
          ],
        },
        tooltip: 'Arrêt humain n°2 : le responsable national signe chaque commande',
        visual: {
          r: 50,
          fill: '#0f172a',
          ring: wait ? '#7c3aed' : '#cbd5e1',
          ringWidth: wait ? 3 : 2,
          icon: 'user',
          textColor: '#fff',
          caption: 'Humain n°2',
          captionSmall: 'responsable national',
          sub: [...humanSub(orders, statusOf), waitingStep(hs.supervisor) ?? ''].filter(Boolean),
          pulse: wait,
        },
      },
    });
  }

  const executed = decisions.filter((d) => statusOf(d) === 'executed_sandbox');
  if (revealed(CHAIN_IDS.sandbox) || !frame.revealed) {
    nodes.push({
      id: CHAIN_IDS.sandbox,
      ...at(CHAIN_IDS.sandbox),
      data: {
        entity: {
          type: 'step',
          title: 'Bac à sable',
          lines: [
            'Les actions approuvées sont « exécutées » sans rien toucher de réel.',
            `${executed.length} exécutée(s)`,
          ],
        },
        tooltip: 'Bac à sable : rien de réel n’est modifié',
        visual: {
          r: 46,
          fill: '#f1f5f9',
          ring: executed.length ? STATUS_HEX.executed_sandbox : '#cbd5e1',
          ringWidth: 2,
          icon: 'box',
          textColor: '#0f172a',
          caption: 'Bac à sable',
          sub: [
            `${executed.length} exécutée(s)`,
            run.status === 'done' ? RUN_STATUS_LABELS.done : '',
          ].filter(Boolean),
        },
      },
    });
    for (const [h, list] of [
      [CHAIN_IDS.human1, transfers],
      [CHAIN_IDS.human2, orders],
    ] as const) {
      const n = list.filter((d) => statusOf(d) === 'executed_sandbox').length;
      if (!nodes.some((x) => x.id === h)) continue;
      edges.push({
        id: `e_${h}_sandbox`,
        source: h,
        target: CHAIN_IDS.sandbox,
        data: {
          color: n ? STATUS_HEX.executed_sandbox : '#cbd5e1',
          width: n ? 4 : 2,
          opacity: n ? 0.9 : 0.6,
          curvature: h === CHAIN_IDS.human1 ? -0.3 : 0,
          arrow: true,
          label: n ? `${n} exécutée(s)` : undefined,
        },
      });
    }
  }

  const ids = new Set(nodes.map((n) => n.id));
  return { nodes, edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
}
