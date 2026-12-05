'use client';

// National flow graph built on React Flow UI registry components (ui.reactflow.dev):
// labeled-group-node (one group per state), base-node (+ header), node-status-indicator,
// node-tooltip. Edges are custom: wide invisible hit area, clickable label "médiane · q90",
// halo on the selected edge. Readable on a projector.

import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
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
import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';

import { BaseNode, BaseNodeContent, BaseNodeHeader, BaseNodeHeaderTitle } from '@/components/base-node';
import { GroupNode } from '@/components/labeled-group-node';
import { NodeStatusIndicator } from '@/components/node-status-indicator';
import { NodeTooltip, NodeTooltipContent, NodeTooltipTrigger } from '@/components/node-tooltip';
import { useRunContext } from '@/components/providers/run-context';
import { formatQty } from '@/components/shared/qty-range';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useFlowGraph } from '@/hooks/queries';
import { ACTION_STATUS_LABELS, STATE_COLORS, STATES, SUPPLIER_NODE_ID } from '@/lib/constants';
import type { ActionStatus, FlowEdge, FlowGraph, FlowNode, StateId } from '@/lib/types';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Layout (static, deterministic: 3 state groups side by side, supplier on top)
// ---------------------------------------------------------------------------

const STORE_W = 196;
const STORE_H = 118;
const COL_GAP = 96;
const ROW_GAP = 96;
const PAD_X = 20;
const PAD_TOP = 56;
const GROUP_GAP = 48;
const GROUP_W = PAD_X * 2 + STORE_W * 2 + COL_GAP;
const GROUP_H = PAD_TOP + STORE_H * 2 + ROW_GAP + 24;
const SUPPLIER_W = 260;

export const EDGE_STATUS_COLORS: Record<ActionStatus, string> = {
  pending: 'var(--primary)',
  approved: 'var(--reliable)',
  rejected: 'var(--unreliable)',
  executed_sandbox: 'var(--reliable)',
  superseded: 'var(--muted-foreground)',
};

type StoreNodeData = { node: FlowNode };
type GroupNodeData = { label: string; state: StateId };
type StoreRFNode = Node<StoreNodeData, 'store'>;
type SupplierRFNode = Node<StoreNodeData, 'supplier'>;
type GroupRFNode = Node<GroupNodeData, 'stateGroup'>;
type RFNode = StoreRFNode | SupplierRFNode | GroupRFNode;
type FlowRFEdge = Edge<{ edge: FlowEdge }, 'flow'>;

function groupOrigin(index: number) {
  return { x: index * (GROUP_W + GROUP_GAP), y: 0 };
}

/** Converts the API FlowGraph into positioned React Flow nodes/edges. */
export function toReactFlow(graph: FlowGraph): { nodes: RFNode[]; edges: FlowRFEdge[] } {
  const states = STATES.filter((s) => graph.nodes.some((n) => n.type === 'store' && n.state_id === s));
  const nodes: RFNode[] = [];
  const abs = new Map<string, { x: number; y: number }>();

  states.forEach((state, gi) => {
    const origin = groupOrigin(gi);
    const hub = graph.nodes.find((n) => n.type === 'state_hub' && n.state_id === state);
    nodes.push({
      id: `group_${state}`,
      type: 'stateGroup',
      position: origin,
      data: { label: hub?.label ?? state, state },
      style: { width: GROUP_W, height: GROUP_H },
      selectable: false,
      draggable: false,
    });
    graph.nodes
      .filter((n) => n.type === 'store' && n.state_id === state)
      .forEach((n, i) => {
        const pos = {
          x: PAD_X + (i % 2) * (STORE_W + COL_GAP),
          y: PAD_TOP + Math.floor(i / 2) * (STORE_H + ROW_GAP),
        };
        abs.set(n.id, { x: origin.x + pos.x, y: origin.y + pos.y });
        nodes.push({
          id: n.id,
          type: 'store',
          position: pos,
          parentId: `group_${state}`,
          extent: 'parent',
          data: { node: n },
          style: { width: STORE_W },
          draggable: false,
        });
      });
  });

  const supplier = graph.nodes.find((n) => n.type === 'supplier');
  if (supplier) {
    const totalW = states.length * GROUP_W + (states.length - 1) * GROUP_GAP;
    const pos = { x: totalW / 2 - SUPPLIER_W / 2, y: -170 };
    abs.set(supplier.id, pos);
    nodes.push({
      id: supplier.id,
      type: 'supplier',
      position: pos,
      data: { node: supplier },
      style: { width: SUPPLIER_W },
      draggable: false,
    });
  }

  const edges: FlowRFEdge[] = graph.edges
    .filter((e) => abs.has(e.source) && abs.has(e.target))
    .map((e) => {
      const s = abs.get(e.source) as { x: number; y: number };
      const t = abs.get(e.target) as { x: number; y: number };
      const [sh, th] = pickHandles(s, t, e.source === SUPPLIER_NODE_ID);
      const color = EDGE_STATUS_COLORS[e.status];
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: sh,
        targetHandle: th,
        type: 'flow',
        data: { edge: e },
        interactionWidth: 36,
        zIndex: e.status === 'pending' ? 2 : 1,
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 18, height: 18 },
        style: {
          stroke: color,
          strokeWidth: e.status === 'rejected' ? 2 : 3,
          strokeDasharray: e.reliability !== 'reliable' ? '7 5' : undefined,
          opacity: e.status === 'rejected' ? 0.5 : 1,
        },
      };
    });

  return { nodes, edges };
}

/** Chooses side handles from relative positions so edges between neighbours stay short. */
function pickHandles(s: { x: number; y: number }, t: { x: number; y: number }, fromSupplier: boolean) {
  if (fromSupplier) return ['b-s', 't-t'] as const;
  const dx = t.x - s.x;
  const dy = t.y - s.y;
  if (Math.abs(dy) > Math.abs(dx)) return dy > 0 ? (['b-s', 't-t'] as const) : (['t-s', 'b-t'] as const);
  return dx > 0 ? (['r-s', 'l-t'] as const) : (['l-s', 'r-t'] as const);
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
        <NodeStatusIndicator status={n.status === 'need' ? 'error' : 'initial'}>
          <BaseNode className={cn('w-full cursor-pointer', popoverOpen && 'ring-4 ring-primary/40')}>
            <BaseNodeHeader className="border-b">
              <BaseNodeHeaderTitle className="num text-xl">{n.label}</BaseNodeHeaderTitle>
              <span
                className={cn(
                  'rounded px-1.5 py-0.5 text-xs font-semibold',
                  n.status === 'need' && 'bg-unreliable/10 text-unreliable',
                  n.status === 'surplus' && 'bg-watch/10 text-watch',
                  n.status === 'ok' && 'bg-muted text-muted-foreground',
                )}
              >
                {NODE_STATUS_LABELS[n.status]}
              </span>
            </BaseNodeHeader>
            <BaseNodeContent className="num gap-y-1 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Rupture</span>
                <span
                  className={cn(
                    'font-semibold',
                    k.days_to_stockout !== null && k.days_to_stockout <= 14 && 'text-unreliable',
                  )}
                >
                  {k.days_to_stockout !== null ? `${k.days_to_stockout} j` : '> 28 j'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Alertes</span>
                <span className="font-semibold">{k.n_alerts}</span>
              </div>
            </BaseNodeContent>
            <Handles />
          </BaseNode>
        </NodeStatusIndicator>
      </NodeTooltipTrigger>
      {!popoverOpen && (
        <NodeTooltipContent position={Position.Top}>
          <div className="num text-xs">
            {k.stock_known === false ? (
              'Stock et demande : pas encore fournis par l’API'
            ) : (
              <>
                Stock simulé {formatQty(k.on_hand)} · demande 28 j {formatQty(k.demand_median)} (médiane) ·{' '}
                {formatQty(k.demand_q90)} (q90)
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
    <div className="relative flex w-full items-center gap-3 rounded-xl border-2 border-foreground bg-foreground px-4 py-3 text-background shadow-lg">
      <FactoryIcon className="size-7 shrink-0" />
      <div className="flex flex-col">
        <span className="text-lg leading-tight font-semibold">{data.node.label}</span>
        <span className="text-xs opacity-80">Commandes fournisseur (superviseur)</span>
      </div>
      <Handles />
    </div>
  );
}

function StateGroupNode({ data }: NodeProps<GroupRFNode>) {
  const color = STATE_COLORS[data.state].hex;
  return (
    <div className="h-full" style={{ ['--group-color' as string]: color }}>
      <GroupNode
        label={
          <span className="text-base font-semibold" style={{ color }}>
            {data.label}
          </span>
        }
        position="top-left"
      />
      <div
        className="pointer-events-none absolute inset-0 rounded-sm border-2"
        style={{ borderColor: `${color}55`, backgroundColor: `${color}0d` }}
      />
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
  const e = data?.edge;
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  // Supplier orders: label just above the target store, offset right of the arrow head, so it never
  // collides with the vertical transfer label sitting mid-gap between two rows.
  const [lx, ly] = e?.kind === 'order' ? [targetX + 95, targetY - 16] : [labelX, labelY];
  const selected = !!e && e.action_id === selectedActionId;
  const dimmed = !!selectedActionId && !selected;
  const color = e ? EDGE_STATUS_COLORS[e.status] : 'var(--primary)';

  return (
    <>
      {selected && (
        <path
          d={edgePath}
          fill="none"
          stroke={color}
          strokeOpacity={0.25}
          strokeWidth={16}
          strokeLinecap="round"
        />
      )}
      <BaseEdge
        path={edgePath}
        markerEnd={markerEnd}
        interactionWidth={interactionWidth ?? 36}
        style={{
          ...style,
          strokeWidth: selected ? 5 : style?.strokeWidth,
          opacity: dimmed ? 0.35 : style?.opacity,
          cursor: 'pointer',
        }}
      />
      {e && (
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
              className={cn(
                'num inline-flex cursor-pointer items-center gap-1 rounded-md border-2 bg-background px-2 py-0.5 text-base font-semibold shadow-sm transition-transform hover:scale-110',
                e.status === 'rejected' && 'line-through opacity-60',
                dimmed && 'opacity-50',
                selected && 'scale-110 ring-4 ring-primary/30',
              )}
              style={{ borderColor: color }}
              title={`${e.kind === 'order' ? 'Commande' : 'Transfert'} ${e.item_id} · ${ACTION_STATUS_LABELS[e.status]}`}
            >
              {e.kind === 'order' ? (
                <FactoryIcon className="size-4 text-muted-foreground" />
              ) : (
                <TruckIcon className="size-4 text-muted-foreground" />
              )}
              {formatQty(e.qty_median)} · {formatQty(e.qty_q90)}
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
      void fitView({ padding: 0.08, duration: 350 });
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
  const nodeKey = useMemo(() => nodes.map((n) => n.id).join(','), [nodes]);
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
          fitViewOptions={{ padding: 0.08 }}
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
          <Background gap={24} size={1} />
          <Controls showInteractive={false} />
          <FitViewOnChange fitKey={`${fitKey}|${nodeKey}`} />
        </ReactFlow>
      </div>
    </InteractionContext.Provider>
  );
}

export function FlowGraphLegend({ className }: { className?: string }) {
  return (
    <div
      className={cn('flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-muted-foreground', className)}
    >
      {(['pending', 'approved', 'rejected'] as const).map((s) => (
        <span key={s} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-1 w-7 rounded" style={{ backgroundColor: EDGE_STATUS_COLORS[s] }} />
          {s === 'approved' ? 'Approuvée / exécutée' : ACTION_STATUS_LABELS[s]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-block w-7 border-t-[3px] border-dashed border-muted-foreground" />
        Prévision à surveiller ou pas fiable
      </span>
      <span className="inline-flex items-center gap-1.5">
        <TruckIcon className="size-4" /> Transfert
      </span>
      <span className="inline-flex items-center gap-1.5">
        <FactoryIcon className="size-4" /> Commande fournisseur
      </span>
      <span>
        <span className="num rounded border bg-background px-1.5 font-semibold text-foreground">
          310 · 420
        </span>{' '}
        = quantité médiane · q90
      </span>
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
        <CardDescription>Transferts dans un même État, commandes depuis les fournisseurs.</CardDescription>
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
          <EmptyState title="Aucun magasin" description="L’exécution n’a pas encore produit de signaux." />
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
