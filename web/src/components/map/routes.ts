// Pure helpers: FlowGraph edges + run actions -> geographic routes (arcs) for the map.

import { AGENT_LABELS, stateOfStore, SUPPLIER_NODE_ID } from "@/lib/constants";
import {
  bezierArc,
  dcLatLng,
  fanBend,
  storeLatLng,
  type Arc,
  type LatLng,
} from "@/lib/geo";
import type { Action, ActionStatus, FlowEdge, StateId } from "@/lib/types";

export interface MapRoute {
  edge: FlowEdge;
  action_id: string;
  state: StateId;
  from: LatLng;
  to: LatLng;
  /** "TX_1" or "dc_TX" */
  fromId: string;
  arc: Arc;
  /** Proposal order (created_at, then API order): drives the replay. */
  order: number;
}

/** Colors by action status (hex: used inside the Leaflet SVG layer). */
export const ROUTE_COLORS: Record<ActionStatus, string> = {
  pending: "#7c3aed",
  approved: "#16a34a",
  executed_sandbox: "#16a34a",
  rejected: "#dc2626",
  superseded: "#94a3b8",
};

export function agentLabel(agent: string): string {
  return AGENT_LABELS[agent] ?? agent;
}

/** Short label for the panel groups and badges: « Agent État TX », « Superviseur ». */
export function agentShortLabel(agent: string): string {
  const m = /^state_agent_(CA|TX|WI)$/.exec(agent);
  if (m) return `Agent État ${m[1]}`;
  if (agent === "supervisor") return "Superviseur";
  return agentLabel(agent);
}

/** Agent order in the panel: state agents CA/TX/WI, then supervisor, then anything else. */
export function agentRank(agent: string): number {
  const order = [
    "state_agent_CA",
    "state_agent_TX",
    "state_agent_WI",
    "supervisor",
  ];
  const i = order.indexOf(agent);
  return i === -1 ? order.length : i;
}

/** Builds arcs for every edge whose endpoints are known. Same-pair arcs fan out. */
export function buildRoutes(
  edges: FlowEdge[],
  actions: Action[] | undefined,
): MapRoute[] {
  const actionIndex = new Map<string, { i: number; t: number }>();
  (actions ?? []).forEach((a, i) => {
    const t = Date.parse(a.created_at);
    actionIndex.set(a.action_id, { i, t: Number.isFinite(t) ? t : 0 });
  });

  // Proposal order: created_at, then API order, then edge order.
  const sorted = edges
    .map((e, i) => ({ e, i, meta: actionIndex.get(e.action_id) }))
    .sort(
      (a, b) =>
        (a.meta?.t ?? Infinity) - (b.meta?.t ?? Infinity) ||
        (a.meta?.i ?? Infinity) - (b.meta?.i ?? Infinity) ||
        a.i - b.i,
    );

  const pairCount = new Map<string, number>();
  const routes: MapRoute[] = [];
  sorted.forEach(({ e }, order) => {
    const to = storeLatLng(e.target);
    if (!to) return;
    const state = stateOfStore(e.target);
    const isOrder = e.source === SUPPLIER_NODE_ID || e.kind === "order";
    const from = isOrder ? dcLatLng(state) : storeLatLng(e.source);
    if (!from) return;
    const fromId = isOrder ? `dc_${state}` : e.source;
    const key = [fromId, e.target].sort().join("|");
    const n = pairCount.get(key) ?? 0;
    pairCount.set(key, n + 1);
    routes.push({
      edge: e,
      action_id: e.action_id,
      state,
      from,
      to,
      fromId,
      arc: bezierArc(from, to, fanBend(n)),
      order,
    });
  });
  return routes;
}

/** Stroke width (px) for a quantity, sqrt-scaled against the largest quantity on the map. */
export function qtyWeight(qty: number, maxQty: number): number {
  if (maxQty <= 0) return 3;
  return 2.5 + 8 * Math.sqrt(Math.max(qty, 0) / maxQty);
}

/** SVG dash pattern: rejected = dotted, superseded = short dashes (grey), unreliable/watch = dashed, else solid (pending flows). */
export function dashFor(e: FlowEdge): string | undefined {
  if (e.status === "rejected") return "1 9";
  if (e.status === "superseded") return "3 8";
  if (e.reliability !== "reliable") return "7 9";
  if (e.status === "pending") return "18 6";
  return undefined;
}
