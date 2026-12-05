// Builds a local FlowGraph (this store + its partner stores / supplier) from the store's
// incoming and outgoing edges, so it can be rendered with the shared FlowGraphView.

import { stateOfStore, STATE_LABELS, SUPPLIER_NODE_ID } from '@/lib/constants';
import type { FlowEdge, FlowGraph, FlowNode, StoreSummary } from '@/lib/types';

const EMPTY_KPIS: FlowNode['kpis'] = {
  on_hand: 0,
  demand_median: 0,
  demand_q90: 0,
  days_to_stockout: null,
  n_alerts: 0,
};

function fallbackNode(id: string): FlowNode {
  if (id === SUPPLIER_NODE_ID) {
    return { id, type: 'supplier', label: 'Fournisseur', kpis: EMPTY_KPIS, status: 'ok' };
  }
  const state = stateOfStore(id);
  return { id, type: 'store', label: id, state_id: state, store_id: id, kpis: EMPTY_KPIS, status: 'ok' };
}

/** KPIs of the focal store computed from its own summary (all depts). */
function focalNode(summary: StoreSummary, ref?: FlowNode): FlowNode {
  if (ref) return ref;
  const dts = summary.depts.map((d) => d.days_to_stockout).filter((d): d is number => d !== null);
  const on_hand = summary.depts.reduce((a, d) => a + d.on_hand, 0);
  const demand_median = summary.depts.reduce((a, d) => a + d.demand_median, 0);
  return {
    id: summary.store_id,
    type: 'store',
    label: summary.store_id,
    state_id: summary.state_id,
    store_id: summary.store_id,
    kpis: {
      on_hand,
      demand_median,
      demand_q90: summary.depts.reduce((a, d) => a + d.demand_q90, 0),
      days_to_stockout: dts.length ? Math.min(...dts) : null,
      n_alerts: summary.depts.filter((d) => d.days_to_stockout !== null && d.days_to_stockout <= 14).length,
    },
    status: on_hand < demand_median ? 'need' : 'ok',
  };
}

/**
 * @param edges incoming + outgoing edges already filtered (e.g. by dept)
 * @param refGraph optional state graph (GET /graph?state=) used to reuse real node KPIs
 */
export function buildStoreFlowGraph(summary: StoreSummary, edges: FlowEdge[], refGraph?: FlowGraph): FlowGraph {
  const ref = new Map((refGraph?.nodes ?? []).map((n) => [n.id, n]));
  const partnerIds = Array.from(
    new Set(edges.flatMap((e) => [e.source, e.target]).filter((id) => id !== summary.store_id)),
  ).sort();

  const nodes: FlowNode[] = [];
  const hub = refGraph?.nodes.find((n) => n.type === 'state_hub' && n.state_id === summary.state_id);
  nodes.push(
    hub ?? {
      id: `hub_${summary.state_id}`,
      type: 'state_hub',
      label: STATE_LABELS[summary.state_id],
      state_id: summary.state_id,
      kpis: EMPTY_KPIS,
      status: 'ok',
    },
  );

  // Order inside the state group (2 columns): partner, focal, partners… keeps the focal store
  // visually central when there is one partner on each side.
  const stores = partnerIds.filter((id) => id !== SUPPLIER_NODE_ID).map((id) => ref.get(id) ?? fallbackNode(id));
  const focal = focalNode(summary, ref.get(summary.store_id));
  const ordered = stores.length ? [stores[0], focal, ...stores.slice(1)] : [focal];
  nodes.push(...ordered);

  if (partnerIds.includes(SUPPLIER_NODE_ID)) nodes.push(ref.get(SUPPLIER_NODE_ID) ?? fallbackNode(SUPPLIER_NODE_ID));

  return { nodes, edges };
}
