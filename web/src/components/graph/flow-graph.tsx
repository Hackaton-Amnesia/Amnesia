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
  storeName,
} from '@/lib/constants';
import { itemName } from '@/lib/item-names';
import { shortItemName } from '@/components/decisions';
import type { ActionStatus, FlowEdge, FlowGraph, FlowNode, StateId } from '@/lib/types';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Layout (static, deterministic: 3 state groups side by side, supplier on top)
// ---------------------------------------------------------------------------

const STORE_W = 196;
const STORE_H = 118;
const COL_GAP = 150;
const ROW_GAP = 120;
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
type FlowRFEdge = Edge<{ edge: FlowEdge }, 'flow'>;

function groupOrigin(index: number) {
  return { x: index * (GROUP_W + GROUP_GAP), y: 0 };
}

/** Converts the API FlowGraph into positioned React Flow nodes/edges. */
export function toReactFlow(graph: FlowGraph): { nodes: RFNode[]; edges: FlowRFEdge[] } {
  const states = STATES.filter((s) =>
    graph.nodes.some((n) => n.type === 'store' && n.state_id === s),
  );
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
        interactionWidth: 28,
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

/** Chooses side handles from relative positions so edges between neighbours stay short. */
function pickHandles(
  s: { x: number; y: number },
  t: { x: number; y: number },
  fromSupplier: boolean,
) {
  if (fromSupplier) return ['b-s', 't-t'] as const;
  const dx = t.x - s.x;
  const dy = t.y - s.y;
  if (Math.abs(dy) > Math.abs(dx))
    return dy > 0 ? (['b-s', 't-t'] as const) : (['t-s', 'b-t'] as const);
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
        position="top-left"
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
      <g onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <BaseEdge
          path={edgePath}
          markerEnd={markerEnd}
          interactionWidth={interactionWidth ?? 28}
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
