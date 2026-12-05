'use client';

// National flow graph built on React Flow UI registry components (ui.reactflow.dev):
// labeled-group-node (one group per state), base-node (+ header), node-status-indicator,
// node-tooltip. Minimalist: thin status-coloured edges, no halo; the label (agent + quantities, in words)
// only shows on hover / selection. Readable on a projector.

import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  NodeToolbar,
  Position,
  ReactFlow,
  useNodesInitialized,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { FactoryIcon, TruckIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  BaseNode,
  BaseNodeContent,
  BaseNodeHeader,
  BaseNodeHeaderTitle,
} from '@/components/base-node';
import { GroupNode } from '@/components/labeled-group-node';
import { NodeTooltip, NodeTooltipContent, NodeTooltipTrigger } from '@/components/node-tooltip';
import { useRunContext } from '@/components/providers/run-context';
import { formatQty } from '@/components/shared/qty-range';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useFlowGraph } from '@/hooks/queries';
import {
  ACTION_STATUS_LABELS,
  STATE_LABELS,
  STATES,
  SUPPLIER_NODE_ID,
  stateOfStore,
  storeName,
} from '@/lib/constants';
import { itemName } from '@/lib/item-names';
import { shortItemName } from '@/components/decisions';
import type { ActionStatus, FlowEdge, FlowGraph, FlowNode, StateId } from '@/lib/types';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Layout (static, deterministic, collision-free)
//   - one dashed group per state, side by side; stores on a « brick » grid of 2 per row, odd rows
//     shifted by half a pitch so that every store's top is reachable by a straight vertical drop;
//   - horizontal gap between stores = 2 × node width, vertical gap = 2 × node height;
//   - supplier centred above all groups; orders run on nested « bus » lanes in the gap between the
//     supplier and the groups and enter stores from the top only;
//   - same-row transfers use left / right handles (straight lines: never more than 2 per row);
//     cross-row transfers use bottom / top handles (curves stay inside the row gap);
//   - every edge end is spread along its node side, so parallel edges never overlap;
//   - group labels sit at the bottom-left, where no edge ever runs.
// ---------------------------------------------------------------------------

const STORE_W = 196;
const STORE_H = 118;
const COL_GAP = Math.round(STORE_W * 1.5);
const ROW_GAP = Math.round(STORE_H * 1.6);
const PITCH_X = STORE_W + COL_GAP;
const PAD_X = 32;
const PAD_TOP = 48;
const PAD_BOTTOM = 56;
const GROUP_GAP = 120;
const SUPPLIER_W = 260;
const SUPPLIER_H = 64;
/** First bus lane below the supplier, then one lane per nested order edge. */
const BUS_TOP = 28;
const BUS_STEP = 10;
/** Spacing between edge ends sharing a node side. */
const END_STEP = 14;
export const EDGE_STATUS_COLORS: Record<ActionStatus, string> = {
  pending: 'var(--primary)',
  approved: 'var(--reliable)',
  rejected: 'var(--unreliable)',
  executed_sandbox: 'var(--reliable)',
  superseded: 'var(--muted-foreground)',
};

/** « l'agent Texas » / « le superviseur » from `proposed_by` (e.g. "state_agent_TX", "supervisor"). */
export function agentPhrase(proposedBy: string): string {
  if (!proposedBy || proposedBy === 'supervisor') return 'le superviseur';
  const m = /([A-Z]{2})$/.exec(proposedBy);
  const state = m?.[1] as StateId | undefined;
  return state && STATE_LABELS[state] ? `l’agent ${STATE_LABELS[state]}` : proposedBy;
}

const STATUS_PHRASE: Record<ActionStatus, string> = {
  pending: 'en attente de signature',
  approved: 'approuvée',
  rejected: 'refusée',
  executed_sandbox: 'exécutée en bac à sable',
  superseded: 'remplacée',
};

/**
 * An edge in words: « Transfert proposé par l'agent Texas — 310 Désodorisant écologique 500 ml de
 * Waco · Castle Heights vers Austin · Mueller (420 pour couvrir le q90) — en attente de signature ».
 */
export function edgeSentence(e: FlowEdge): string {
  const what = e.kind === 'order' ? 'Commande proposée' : 'Transfert proposé';
  const from = e.source === SUPPLIER_NODE_ID ? 'du fournisseur' : `de ${storeName(e.source)}`;
  return `${what} par ${agentPhrase(e.proposed_by)} — ${formatQty(e.qty_median)} ${itemName(e.item_id)} ${from} vers ${storeName(e.target)} (${formatQty(e.qty_q90)} pour couvrir le q90) — ${STATUS_PHRASE[e.status]}`;
}

/** A store node in words: « Austin · Mueller — rupture dans 9 jours ». */
export function nodeSentence(n: FlowNode): string {
  const d = n.kpis.days_to_stockout;
  const name = n.store_id || n.type === 'store' ? storeName(n.store_id ?? n.id) : n.label;
  return `${name} — ${d !== null ? `rupture dans ${d} jour${d > 1 ? 's' : ''}` : 'pas de rupture prévue sur 28 jours'}`;
}

/** One-sentence caption: what this graph really shows. */
export const FLOW_GRAPH_CAPTION =
  'Chaque flèche est une décision proposée par un agent : un transfert de stock entre deux magasins du même État, ou une commande au fournisseur (en haut). Couleur = statut (en attente, approuvée, refusée), pointillé = prévision peu fiable. Survolez une flèche pour la lire, cliquez pour voir pourquoi et décider.';

type StoreNodeData = { node: FlowNode };
type GroupNodeData = { label: string; state: StateId };
type StoreRFNode = Node<StoreNodeData, 'store'>;
type SupplierRFNode = Node<StoreNodeData, 'supplier'>;
type GroupRFNode = Node<GroupNodeData, 'stateGroup'>;
type RFNode = StoreRFNode | SupplierRFNode | GroupRFNode;
/** sOff / tOff: shift of each end along its node side; bus: order lane depth below the supplier. */
type FlowRFEdge = Edge<{ edge: FlowEdge; sOff: number; tOff: number; bus: number }, 'flow'>;

type Side = 't' | 'b' | 'l' | 'r';
type Box = { x: number; y: number; w: number; h: number; row: number };

/** Store position inside its group (brick grid: 2 per row, odd rows shifted by half a pitch). */
function storeSlot(i: number) {
  const row = Math.floor(i / 2);
  const col = i % 2;
  return {
    x: PAD_X + col * PITCH_X + (row % 2) * (PITCH_X / 2),
    y: PAD_TOP + row * (STORE_H + ROW_GAP),
    row,
  };
}

function groupSize(n: number) {
  const rows = Math.max(1, Math.ceil(n / 2));
  let right = 0;
  for (let i = 0; i < n; i++) right = Math.max(right, storeSlot(i).x + STORE_W);
  return { w: right + PAD_X, h: PAD_TOP + rows * STORE_H + (rows - 1) * ROW_GAP + PAD_BOTTOM };
}

/** Sides used by an edge, from the relative position of its two nodes. */
function edgeSides(s: Box, t: Box, isOrder: boolean): [Side, Side] {
  if (isOrder) return ['b', 't'];
  if (s.row === t.row) return t.x >= s.x ? ['r', 'l'] : ['l', 'r'];
  return t.y > s.y ? ['b', 't'] : ['t', 'b'];
}

/** Converts the API FlowGraph into positioned React Flow nodes/edges. */
export function toReactFlow(graph: FlowGraph): { nodes: RFNode[]; edges: FlowRFEdge[] } {
  const states = STATES.filter((s) =>
    graph.nodes.some((n) => n.type === 'store' && n.state_id === s),
  );
  const nodes: RFNode[] = [];
  const boxes = new Map<string, Box>();

  let x = 0;
  let maxH = 0;
  states.forEach((state) => {
    const stores = graph.nodes
      .filter((n) => n.type === 'store' && n.state_id === state)
      .sort((a, b) => a.id.localeCompare(b.id));
    const size = groupSize(stores.length);
    const origin = { x, y: 0 };
    const hub = graph.nodes.find((n) => n.type === 'state_hub' && n.state_id === state);
    nodes.push({
      id: `group_${state}`,
      type: 'stateGroup',
      position: origin,
      data: { label: hub?.label ?? state, state },
      style: { width: size.w, height: size.h },
      selectable: false,
      draggable: false,
      zIndex: -1,
    });
    stores.forEach((n, i) => {
      const slot = storeSlot(i);
      boxes.set(n.id, {
        x: origin.x + slot.x,
        y: origin.y + slot.y,
        w: STORE_W,
        h: STORE_H,
        row: slot.row,
      });
      nodes.push({
        id: n.id,
        type: 'store',
        position: { x: slot.x, y: slot.y },
        parentId: `group_${state}`,
        extent: 'parent',
        data: { node: n },
        style: { width: STORE_W },
        draggable: false,
      });
    });
    x += size.w + GROUP_GAP;
    maxH = Math.max(maxH, size.h);
  });
  const totalW = Math.max(0, x - GROUP_GAP);

  const kept = [...graph.edges]
    .filter((e) => boxes.has(e.target) && (boxes.has(e.source) || e.source === SUPPLIER_NODE_ID))
    .sort((a, b) => a.id.localeCompare(b.id));
  const nOrders = kept.filter((e) => e.source === SUPPLIER_NODE_ID).length;

  const supplier = graph.nodes.find((n) => n.type === 'supplier');
  if (supplier) {
    // Gap tall enough for every nested bus lane, plus air above the groups.
    const gap = Math.max(140, BUS_TOP + nOrders * BUS_STEP + 60);
    const pos = { x: totalW / 2 - SUPPLIER_W / 2, y: -(gap + SUPPLIER_H) };
    boxes.set(supplier.id, { ...pos, w: SUPPLIER_W, h: SUPPLIER_H, row: -1 });
    nodes.push({
      id: supplier.id,
      type: 'supplier',
      position: pos,
      data: { node: supplier },
      style: { width: SUPPLIER_W },
      draggable: false,
    });
  }

  // 1. sides of each edge, 2. spread the ends sharing a node side, 3. nest the order bus lanes.
  const routed = kept
    .filter((e) => boxes.has(e.source))
    .map((e) => {
      const s = boxes.get(e.source) as Box;
      const t = boxes.get(e.target) as Box;
      const [ss, ts] = edgeSides(s, t, e.source === SUPPLIER_NODE_ID);
      return { e, s, t, ss, ts, sOff: 0, tOff: 0, bus: 0 };
    });
  type Routed = (typeof routed)[number];
  const pairKey = (r: Routed) => [r.e.source, r.e.target].sort().join('|');
  const ends = new Map<string, { r: Routed; end: 's' | 't'; other: Box; box: Box; side: Side }[]>();
  for (const r of routed) {
    for (const end of ['s', 't'] as const) {
      const id = end === 's' ? r.e.source : r.e.target;
      const side = end === 's' ? r.ss : r.ts;
      const key = `${id}:${side}`;
      const list = ends.get(key) ?? [];
      list.push({ r, end, other: end === 's' ? r.t : r.s, box: end === 's' ? r.s : r.t, side });
      ends.set(key, list);
    }
  }
  for (const list of ends.values()) {
    const vertical = list[0].side === 'l' || list[0].side === 'r';
    list.sort(
      (a, b) =>
        (vertical ? a.other.y - b.other.y : a.other.x - b.other.x) ||
        pairKey(a.r).localeCompare(pairKey(b.r)) ||
        a.r.e.id.localeCompare(b.r.e.id),
    );
    const span = (vertical ? list[0].box.h * 0.7 : list[0].box.w - 32) || 1;
    const step = list.length > 1 ? Math.min(END_STEP, span / (list.length - 1)) : 0;
    list.forEach((item, i) => {
      const off = (i - (list.length - 1) / 2) * step;
      if (item.end === 's') item.r.sOff = off;
      else item.r.tOff = off;
    });
  }
  const orders = routed.filter((r) => r.e.source === SUPPLIER_NODE_ID);
  const sx = (r: Routed) => r.s.x + r.s.w / 2 + r.sOff;
  const tx = (r: Routed) => r.t.x + r.t.w / 2 + r.tOff;
  // Outermost target gets the highest lane, so nested lanes never cross.
  orders
    .filter((r) => tx(r) < sx(r))
    .sort((a, b) => tx(a) - tx(b))
    .forEach((r, i) => (r.bus = BUS_TOP + i * BUS_STEP));
  orders
    .filter((r) => tx(r) >= sx(r))
    .sort((a, b) => tx(b) - tx(a))
    .forEach((r, i) => (r.bus = BUS_TOP + i * BUS_STEP));

  // Cross-row transfers sharing a row gap each get their own horizontal lane (no overlap).
  const gaps = new Map<string, Routed[]>();
  for (const r of routed) {
    if (r.e.source === SUPPLIER_NODE_ID || r.s.row === r.t.row) continue;
    const key = `${stateOfStore(r.e.target)}:${Math.min(r.s.row, r.t.row)}`;
    gaps.set(key, [...(gaps.get(key) ?? []), r]);
  }
  for (const list of gaps.values()) {
    list.sort((a, b) => tx(a) - tx(b) || a.e.id.localeCompare(b.e.id));
    list.forEach((r, i) => (r.bus = (i - (list.length - 1) / 2) * BUS_STEP));
  }

  const edges: FlowRFEdge[] = routed.map(({ e, ss, ts, sOff, tOff, bus }) => {
    const color = EDGE_STATUS_COLORS[e.status];
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: `${ss}-s`,
      targetHandle: `${ts}-t`,
      type: 'flow',
      data: { edge: e, sOff, tOff, bus },
      interactionWidth: 20,
      zIndex: e.status === 'pending' ? 2 : 1,
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
      style: {
        stroke: color,
        strokeWidth: e.status === 'rejected' ? 1 : 1.5,
        strokeDasharray: e.reliability !== 'reliable' ? '5 4' : undefined,
        opacity: e.status === 'rejected' ? 0.45 : 1,
      },
    };
  });

  return { nodes, edges };
}

/** Moves a handle point along its node side (top/bottom: along x, left/right: along y). */
function shift(x: number, y: number, pos: Position, off: number): [number, number] {
  return pos === Position.Top || pos === Position.Bottom ? [x + off, y] : [x, y + off];
}

/** Orthogonal path with rounded corners through the given points. */
function roundedPath(pts: [number, number][], radius = 8): string {
  const clean = pts.filter(
    (p, i) => i === 0 || Math.abs(p[0] - pts[i - 1][0]) + Math.abs(p[1] - pts[i - 1][1]) > 0.5,
  );
  let d = `M ${clean[0][0]},${clean[0][1]}`;
  for (let i = 1; i < clean.length; i++) {
    const [x, y] = clean[i];
    const next = clean[i + 1];
    if (!next) {
      d += ` L ${x},${y}`;
      break;
    }
    const [px, py] = clean[i - 1];
    const r = Math.min(
      radius,
      Math.hypot(x - px, y - py) / 2,
      Math.hypot(next[0] - x, next[1] - y) / 2,
    );
    const inX = x - Math.sign(x - px) * r;
    const inY = y - Math.sign(y - py) * r;
    const outX = x + Math.sign(next[0] - x) * r;
    const outY = y + Math.sign(next[1] - y) * r;
    d += ` L ${inX},${inY} Q ${x},${y} ${outX},${outY}`;
  }
  return d;
}

// ---------------------------------------------------------------------------
// Interaction context (selection + callbacks shared with custom nodes / edges)
// ---------------------------------------------------------------------------

interface FlowGraphInteraction {
  selectedActionId: string | null;
  selectedNodeId: string | null;
  onEdgeClick?: (edge: FlowEdge) => void;
  renderNodePopover?: (node: FlowNode) => ReactNode;
}

const InteractionContext = createContext<FlowGraphInteraction>({
  selectedActionId: null,
  selectedNodeId: null,
});

// ---------------------------------------------------------------------------
// Node & edge components
// ---------------------------------------------------------------------------

const SIDES = [
  { id: 't', pos: Position.Top },
  { id: 'b', pos: Position.Bottom },
  { id: 'l', pos: Position.Left },
  { id: 'r', pos: Position.Right },
] as const;

function Handles() {
  return (
    <>
      {SIDES.map(({ id, pos }) => (
        <Handle
          key={`${id}-s`}
          id={`${id}-s`}
          type="source"
          position={pos}
          className="opacity-0"
          isConnectable={false}
        />
      ))}
      {SIDES.map(({ id, pos }) => (
        <Handle
          key={`${id}-t`}
          id={`${id}-t`}
          type="target"
          position={pos}
          className="opacity-0"
          isConnectable={false}
        />
      ))}
    </>
  );
}

export const NODE_STATUS_LABELS: Record<FlowNode['status'], string> = {
  need: 'Besoin',
  surplus: 'Excédent',
  ok: 'Équilibré',
};

function StoreNode({ data }: NodeProps<StoreRFNode>) {
  const n = data.node;
  const k = n.kpis;
  const { selectedNodeId, renderNodePopover } = useContext(InteractionContext);
  const popoverOpen = selectedNodeId === n.id && !!renderNodePopover;
  return (
    <NodeTooltip>
      <NodeTooltipTrigger>
        <BaseNode
          className={cn(
            'w-full cursor-pointer shadow-none',
            popoverOpen && 'ring-2 ring-primary/40',
          )}
          title={nodeSentence(n)}
        >
          <BaseNodeHeader className="border-b py-2">
            <BaseNodeHeaderTitle className="text-base leading-tight">
              {storeName(n.store_id ?? n.id)}
            </BaseNodeHeaderTitle>
            <span className="text-xs text-muted-foreground">{NODE_STATUS_LABELS[n.status]}</span>
          </BaseNodeHeader>
          <BaseNodeContent className="num gap-y-1 text-sm">
            <span
              className={cn(
                k.days_to_stockout !== null && k.days_to_stockout <= 14
                  ? 'font-semibold text-unreliable'
                  : 'text-muted-foreground',
              )}
            >
              {k.days_to_stockout !== null
                ? `Rupture dans ${k.days_to_stockout} j`
                : 'Pas de rupture sur 28 j'}
            </span>
            <span className="text-xs text-muted-foreground">
              {k.n_alerts} alerte{k.n_alerts > 1 ? 's' : ''} · {n.store_id ?? n.id}
            </span>
          </BaseNodeContent>
          <Handles />
        </BaseNode>
      </NodeTooltipTrigger>
      {!popoverOpen && (
        <NodeTooltipContent position={Position.Top}>
          <div className="num text-xs">
            {k.stock_known === false ? (
              'Stock et demande : pas encore fournis par l’API'
            ) : (
              <>
                Stock simulé {formatQty(k.on_hand)} · demande 28 j {formatQty(k.demand_median)}{' '}
                (médiane) · {formatQty(k.demand_q90)} (q90)
              </>
            )}
          </div>
        </NodeTooltipContent>
      )}
      {popoverOpen && (
        <NodeToolbar isVisible position={Position.Bottom} offset={12} className="nodrag nopan">
          {renderNodePopover(n)}
        </NodeToolbar>
      )}
    </NodeTooltip>
  );
}

function SupplierNode({ data }: NodeProps<SupplierRFNode>) {
  return (
    <div className="relative flex w-full items-center gap-3 rounded-lg border bg-card px-4 py-2.5">
      <FactoryIcon className="size-5 shrink-0 text-muted-foreground" />
      <div className="flex flex-col">
        <span className="text-lg leading-tight font-semibold">{data.node.label}</span>
        <span className="text-xs text-muted-foreground">
          Commandes au fournisseur, proposées par le superviseur
        </span>
      </div>
      <Handles />
    </div>
  );
}

function StateGroupNode({ data }: NodeProps<GroupRFNode>) {
  return (
    <div className="h-full">
      <GroupNode
        label={
          <span className="text-sm font-medium text-muted-foreground">
            {STATE_LABELS[data.state] ?? data.label} — transferts possibles entre ces magasins
          </span>
        }
        position="bottom-left"
      />
      <div className="pointer-events-none absolute inset-0 rounded-sm border border-dashed border-border" />
    </div>
  );
}

function FlowEdgeComponent({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  interactionWidth,
  data,
}: EdgeProps<FlowRFEdge>) {
  const { selectedActionId, onEdgeClick } = useContext(InteractionContext);
  const [hovered, setHovered] = useState(false);
  const e = data?.edge;
  const [x1, y1] = shift(sourceX, sourceY, sourcePosition, data?.sOff ?? 0);
  const [x2, y2] = shift(targetX, targetY, targetPosition, data?.tOff ?? 0);
  let edgePath: string;
  let lx: number;
  let ly: number;
  if (e?.kind === 'order' || e?.source === SUPPLIER_NODE_ID) {
    // Supplier order: down to its own bus lane, across, then straight down into the store's top.
    // Label on the lane (between the supplier and the groups: no node there).
    const busY = y1 + (data?.bus ?? 28);
    edgePath = roundedPath([
      [x1, y1],
      [x1, busY],
      [x2, busY],
      [x2, y2],
    ]);
    [lx, ly] = Math.abs(x2 - x1) > 160 ? [(x1 + x2) / 2, busY] : [x2, busY];
  } else {
    // Transfer: orthogonal, right angles (radius 8). Same row: straight line between the two
    // facing sides. Different rows: down / up to the edge's own lane inside the row gap, across,
    // then straight into the other store. Label on the middle segment, always in a gap.
    const lane = data?.bus ?? 0;
    if (sourcePosition === Position.Left || sourcePosition === Position.Right) {
      const midX = (x1 + x2) / 2 + lane;
      edgePath = roundedPath([
        [x1, y1],
        [midX, y1],
        [midX, y2],
        [x2, y2],
      ]);
      [lx, ly] = [midX, (y1 + y2) / 2];
    } else {
      const midY = (y1 + y2) / 2 + lane;
      edgePath = roundedPath([
        [x1, y1],
        [x1, midY],
        [x2, midY],
        [x2, y2],
      ]);
      [lx, ly] = [(x1 + x2) / 2, midY];
    }
  }
  const selected = !!e && e.action_id === selectedActionId;
  const dimmed = !!selectedActionId && !selected;
  const color = e ? EDGE_STATUS_COLORS[e.status] : 'var(--primary)';

  return (
    <>
      <g onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <BaseEdge
          path={edgePath}
          markerEnd={markerEnd}
          interactionWidth={interactionWidth ?? 20}
          style={{
            ...style,
            strokeWidth: selected || hovered ? 2.5 : style?.strokeWidth,
            opacity: dimmed ? 0.3 : style?.opacity,
            cursor: 'pointer',
          }}
        />
        {e && <title>{edgeSentence(e)}</title>}
      </g>
      {e && (selected || hovered) && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan pointer-events-auto absolute"
            style={{
              transform: `translate(-50%, -50%) translate(${lx}px,${ly}px)`,
              zIndex: selected ? 10 : e.status === 'pending' ? 5 : 1,
            }}
          >
            <button
              type="button"
              onClick={() => onEdgeClick?.(e)}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={() => setHovered(false)}
              className={cn(
                'max-w-[220px] cursor-pointer truncate rounded-md border bg-background px-2 py-0.5 text-left text-xs',
                e.status === 'rejected' && 'opacity-70',
              )}
              style={{ borderColor: color }}
              title={`${edgeSentence(e)} (${e.item_id})`}
            >
              {agentPhrase(e.proposed_by)
                .replace(/^l’agent /, 'Agent ')
                .replace(/^le s/, 'S')}{' '}
              · {formatQty(e.qty_median)} {shortItemName(e.item_id)} · {STATUS_PHRASE[e.status]}
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { store: StoreNode, supplier: SupplierNode, stateGroup: StateGroupNode };
const edgeTypes = { flow: FlowEdgeComponent };

/** Re-fits the viewport when the set of nodes changes (filter change), once nodes are measured. */
function FitViewOnChange({ fitKey }: { fitKey: string }) {
  const { fitView } = useReactFlow();
  const initialized = useNodesInitialized();
  useEffect(() => {
    if (!initialized) return;
    const id = requestAnimationFrame(() => {
      void fitView({ padding: 0.2, duration: 350 });
    });
    return () => cancelAnimationFrame(id);
  }, [fitKey, initialized, fitView]);
  return null;
}

// ---------------------------------------------------------------------------
// Public components
// ---------------------------------------------------------------------------

export interface FlowGraphViewProps {
  graph: FlowGraph;
  /** Edge line or label clicked. Use edge.action_id to open the decision. */
  onEdgeClick?: (edge: FlowEdge) => void;
  onNodeClick?: (node: FlowNode) => void;
  onPaneClick?: () => void;
  /** Highlights the edge carrying this action (halo, thicker line, others dimmed). */
  selectedActionId?: string | null;
  /** Store node whose popover (renderNodePopover) is shown. */
  selectedNodeId?: string | null;
  /** Content of the popover shown under the selected store node. */
  renderNodePopover?: (node: FlowNode) => ReactNode;
  /** Extra key that forces a fit view when it changes (e.g. the active filters). */
  fitKey?: string;
  className?: string;
}

/** Pure view: renders a FlowGraph. Wire decisions via onEdgeClick (edge.action_id). */
export function FlowGraphView({
  graph,
  onEdgeClick,
  onNodeClick,
  onPaneClick,
  selectedActionId = null,
  selectedNodeId = null,
  renderNodePopover,
  fitKey = '',
  className,
}: FlowGraphViewProps) {
  const { nodes, edges } = useMemo(() => toReactFlow(graph), [graph]);
  // Re-fit whenever the laid-out content changes (filter, new nodes, supplier gap growing with orders).
  const nodeKey = useMemo(
    () =>
      `${nodes.map((n) => `${n.id}@${n.position.x},${n.position.y}`).join(',')}#${edges.length}`,
    [nodes, edges],
  );
  const interaction = useMemo<FlowGraphInteraction>(
    () => ({ selectedActionId, selectedNodeId, onEdgeClick, renderNodePopover }),
    [selectedActionId, selectedNodeId, onEdgeClick, renderNodePopover],
  );
  return (
    <InteractionContext.Provider value={interaction}>
      <div className={cn('h-[620px] w-full overflow-hidden rounded-lg border bg-card', className)}>
        <ReactFlow<RFNode, FlowRFEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          minZoom={0.2}
          nodesConnectable={false}
          nodesDraggable={false}
          elementsSelectable={false}
          proOptions={{ hideAttribution: true }}
          onEdgeClick={(_, edge) => edge.data && onEdgeClick?.(edge.data.edge)}
          onNodeClick={(_, node) => {
            if (node.type === 'store' || node.type === 'supplier') onNodeClick?.(node.data.node);
            else onPaneClick?.();
          }}
          onPaneClick={() => onPaneClick?.()}
        >
          <Background gap={32} size={0.5} />
          <Controls showInteractive={false} />
          <FitViewOnChange fitKey={`${fitKey}|${nodeKey}`} />
        </ReactFlow>
      </div>
    </InteractionContext.Provider>
  );
}

/** Plain-French caption shown above the graph. */
export function FlowGraphCaption({ className }: { className?: string }) {
  return <p className={cn('text-sm text-muted-foreground', className)}>{FLOW_GRAPH_CAPTION}</p>;
}

/** Legend, collapsed by default (the caption already says what the graph is). */
export function FlowGraphLegend({ className }: { className?: string }) {
  return (
    <details className={cn('text-sm text-muted-foreground', className)}>
      <summary className="cursor-pointer select-none">Légende</summary>
      <FlowGraphLegendBody className="mt-2" />
    </details>
  );
}

function FlowGraphLegendBody({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-muted-foreground',
        className,
      )}
    >
      {(['pending', 'approved', 'rejected'] as const).map((s) => (
        <span key={s} className="inline-flex items-center gap-1.5">
          <span
            className="inline-block h-0.5 w-7 rounded"
            style={{ backgroundColor: EDGE_STATUS_COLORS[s] }}
          />
          {s === 'approved' ? 'Approuvée / exécutée' : ACTION_STATUS_LABELS[s]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-block w-7 border-t border-dashed border-muted-foreground" />
        Prévision à surveiller ou pas fiable
      </span>
      <span className="inline-flex items-center gap-1.5">
        <TruckIcon className="size-4" /> Transfert
      </span>
      <span className="inline-flex items-center gap-1.5">
        <FactoryIcon className="size-4" /> Commande fournisseur
      </span>
      <span>Survol d’une flèche = agent, produit, quantité médiane et q90, statut</span>
    </div>
  );
}

/** Demo bound to the current run (kept for reuse in other views; no decision wiring). */
export function FlowGraphDemo() {
  const { runId } = useRunContext();
  const graph = useFlowGraph(runId);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Flux proposés entre magasins</CardTitle>
        <CardDescription>{FLOW_GRAPH_CAPTION}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {graph.isLoading || !runId ? (
          <LoadingState label="Chargement du graphe…" rows={1} />
        ) : graph.error ? (
          <ErrorState
            title="Impossible de charger le graphe"
            error={graph.error}
            onRetry={() => graph.refetch()}
          />
        ) : !graph.data || graph.data.nodes.length === 0 ? (
          <EmptyState
            title="Aucun magasin"
            description="L’exécution n’a pas encore produit de signaux."
          />
        ) : (
          <>
            <FlowGraphLegend />
            <FlowGraphView graph={graph.data} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
