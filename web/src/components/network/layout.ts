// Layouts. « Réseau logistique »: d3-force simulation computed once (deterministic seed), then
// frozen. « Chaîne de décision »: fixed columns left → right, rows grouped by state.

import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';

import { SUPPLIER_NODE_ID } from '@/lib/constants';
import type { StateId } from '@/lib/types';

export interface XY {
  x: number;
  y: number;
}

export interface ForceInput {
  id: string;
  r: number;
  /** Cluster (state) the node belongs to; supplier has none. */
  group: StateId | null;
  hub?: boolean;
}

/** Cluster anchors: CA left, WI right, TX below, supplier on top (orders radiate downwards). */
const ANCHORS: Record<StateId, XY> = {
  CA: { x: -440, y: 40 },
  TX: { x: 0, y: 430 },
  WI: { x: 440, y: 40 },
};
const SUPPLIER_POS: XY = { x: 0, y: -220 };

/** Linear congruential generator (deterministic randomSource for d3-force). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface SimNode extends SimulationNodeDatum {
  id: string;
  r: number;
  group: StateId | null;
  hub: boolean;
}

export function forceLayout(
  nodes: ForceInput[],
  links: { source: string; target: string; strength: number }[],
): Map<string, XY> {
  const byGroup = new Map<string, number>();
  const sim: SimNode[] = nodes.map((n) => {
    const k = byGroup.get(n.group ?? '_') ?? 0;
    byGroup.set(n.group ?? '_', k + 1);
    const a = n.group ? ANCHORS[n.group] : SUPPLIER_POS;
    const angle = (k * 2 * Math.PI) / 5 + 0.4;
    const base = n.hub || !n.group ? 0 : 170;
    const sn: SimNode = {
      id: n.id,
      r: n.r,
      group: n.group,
      hub: !!n.hub,
      x: a.x + base * Math.cos(angle),
      y: a.y + base * Math.sin(angle),
    };
    if (n.id === SUPPLIER_NODE_ID) {
      sn.fx = SUPPLIER_POS.x;
      sn.fy = SUPPLIER_POS.y;
    }
    return sn;
  });
  const ids = new Set(sim.map((n) => n.id));
  const simLinks: (SimulationLinkDatum<SimNode> & { strength: number })[] = links
    .filter((l) => ids.has(l.source) && ids.has(l.target))
    .map((l) => ({ source: l.source, target: l.target, strength: l.strength }));

  const simulation = forceSimulation<SimNode>(sim)
    .randomSource(lcg(42))
    .force(
      'charge',
      forceManyBody<SimNode>().strength((n) => (n.hub ? -2000 : -1500)),
    )
    .force(
      'link',
      forceLink<SimNode, SimulationLinkDatum<SimNode> & { strength: number }>(simLinks)
        .id((n) => n.id)
        .distance((l) => (l.strength >= 0.5 ? 300 : 360))
        .strength((l) => l.strength),
    )
    .force(
      'collide',
      forceCollide<SimNode>()
        .radius((n) => n.r + 120)
        .strength(1),
    )
    .force(
      'x',
      forceX<SimNode>((n) => (n.group ? ANCHORS[n.group].x : SUPPLIER_POS.x)).strength((n) =>
        n.hub ? 0.9 : 0.08,
      ),
    )
    .force(
      'y',
      forceY<SimNode>((n) => (n.group ? ANCHORS[n.group].y : SUPPLIER_POS.y)).strength((n) =>
        n.hub ? 0.9 : 0.08,
      ),
    )
    .stop();
  for (let i = 0; i < 400; i++) simulation.tick();

  const out = new Map<string, XY>();
  for (const n of sim) out.set(n.id, { x: Math.round(n.x ?? 0), y: Math.round(n.y ?? 0) });
  return out;
}

/** Spreads desired y positions so that consecutive items keep at least `gap` between them. */
export function pack(items: { id: string; y: number }[], gap: number): Map<string, number> {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  const out = new Map<string, number>();
  let prev = -Infinity;
  for (const it of sorted) {
    const y = Math.max(it.y, prev + gap);
    out.set(it.id, y);
    prev = y;
  }
  // Re-center the column on its desired mean so packing does not drift downwards.
  if (sorted.length) {
    const want = sorted.reduce((a, b) => a + b.y, 0) / sorted.length;
    const got = [...out.values()].reduce((a, b) => a + b, 0) / out.size;
    const d = want - got;
    for (const [k, v] of out) out.set(k, v + d);
  }
  return out;
}

export function mean(values: number[], fallback = 0): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : fallback;
}

// ---------------------------------------------------------------------------
// Edge geometry between two circles (quadratic curve, clipped at both radii)
// ---------------------------------------------------------------------------

export interface EdgeGeometry {
  path: string;
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  /** Curve midpoint (label anchor). */
  mx: number;
  my: number;
}

export function edgeGeometry(
  s: XY,
  rs: number,
  t: XY,
  rt: number,
  curvature: number,
  arrowGap = 4,
): EdgeGeometry {
  const dx = t.x - s.x;
  const dy = t.y - s.y;
  const dist = Math.hypot(dx, dy) || 1;
  // Control point: midpoint shifted perpendicular to the segment (a→b and b→a bend opposite ways).
  const nx = -dy / dist;
  const ny = dx / dist;
  const cx = (s.x + t.x) / 2 + nx * curvature * dist;
  const cy = (s.y + t.y) / 2 + ny * curvature * dist;
  const clip = (p: XY, r: number) => {
    const ux = cx - p.x;
    const uy = cy - p.y;
    const l = Math.hypot(ux, uy) || 1;
    return { x: p.x + (ux / l) * r, y: p.y + (uy / l) * r };
  };
  const a = clip(s, rs + 2);
  const b = clip(t, rt + arrowGap);
  const mx = 0.25 * a.x + 0.5 * cx + 0.25 * b.x;
  const my = 0.25 * a.y + 0.5 * cy + 0.25 * b.y;
  return {
    path: `M ${a.x},${a.y} Q ${cx},${cy} ${b.x},${b.y}`,
    sx: a.x,
    sy: a.y,
    cx,
    cy,
    tx: b.x,
    ty: b.y,
    mx,
    my,
  };
}
