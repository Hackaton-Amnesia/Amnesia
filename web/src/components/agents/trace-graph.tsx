'use client';

// Execution graph of a run, built from the Langfuse trace (GET /runs/{id}/trace-graph).
// Top-down tidy tree computed here from parent_id (no layout dependency): leaves get
// consecutive slots, a parent is centered over its children, depth gives the row.

import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  BotIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  FolderTreeIcon,
  SparklesIcon,
  WrenchIcon,
  XIcon,
  ZapIcon,
  type LucideIcon,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';

import {
  BaseNode,
  BaseNodeContent,
  BaseNodeHeader,
  BaseNodeHeaderTitle,
} from '@/components/base-node';
import { NodeStatusIndicator } from '@/components/node-status-indicator';
import { EmptyState } from '@/components/shared/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { TraceGraph, TraceNode } from '@/lib/types';
import { cn } from '@/lib/utils';

import { agentColor, agentLabel, formatCost, formatDuration, formatTokens } from './format';

// ---------------------------------------------------------------------------
// Types & styles
// ---------------------------------------------------------------------------

type TraceType = TraceNode['type'];

const TYPE_META: Record<
  TraceType,
  { label: string; icon: LucideIcon; className: string; hex: string }
> = {
  span: {
    label: 'Étape (span)',
    icon: FolderTreeIcon,
    className: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
    hex: '#64748b',
  },
  generation: {
    label: 'Génération LLM',
    icon: SparklesIcon,
    className: 'bg-brand/10 text-[#b93a09] dark:text-[#ff8204]',
    hex: '#fa500f',
  },
  tool: {
    label: 'Outil',
    icon: WrenchIcon,
    className: 'bg-sky-500/10 text-sky-600 dark:text-sky-300',
    hex: '#0284c7',
  },
  event: {
    label: 'Événement',
    icon: ZapIcon,
    className: 'bg-amber-500/10 text-amber-600 dark:text-amber-300',
    hex: '#d97706',
  },
};

type TraceNodeData = { node: TraceNode; selected: boolean; stacked: boolean };
type TraceRFNode = Node<TraceNodeData, 'trace'>;

const NODE_W = 210;
const NODE_H = 112;
const X_GAP = 44;
const Y_GAP = 64;
const STACK_INDENT = 28;
const STACK_H = 92;

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export interface TreeLayout {
  pos: Map<string, { x: number; y: number }>;
  /** Leaves stacked vertically under their parent (file-tree style), entered from the left. */
  stacked: Set<string>;
}

/**
 * Top-down tidy tree from parent_id: leaves of a branch get consecutive slots and a parent is
 * centered over its children. When all children of a node are leaves (tool calls under a
 * generation), they are stacked vertically under it instead, which keeps the tree narrow.
 */
export function layoutTree(nodes: TraceNode[]): TreeLayout {
  const ids = new Set(nodes.map((n) => n.id));
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const n of nodes) {
    if (n.parent_id && ids.has(n.parent_id) && n.parent_id !== n.id) {
      const list = children.get(n.parent_id) ?? [];
      list.push(n.id);
      children.set(n.parent_id, list);
    } else {
      roots.push(n.id);
    }
  }

  const pos = new Map<string, { x: number; y: number }>();
  const stacked = new Set<string>();
  const visited = new Set<string>();
  let nextSlot = 0;
  const xOf = (slot: number) => slot * (NODE_W + X_GAP);
  const yOf = (depth: number) => depth * (NODE_H + Y_GAP);

  // Returns the x center (in slots) of the subtree rooted at id.
  const place = (id: string, depth: number): number => {
    visited.add(id);
    const kids = (children.get(id) ?? []).filter((k) => !visited.has(k));
    const allLeaves = kids.every((k) => !(children.get(k) ?? []).length);
    let center: number;
    if (!kids.length) {
      center = nextSlot;
      nextSlot += 1;
    } else if (allLeaves && depth > 0) {
      center = nextSlot;
      nextSlot += 1;
      kids.forEach((k, i) => {
        visited.add(k);
        stacked.add(k);
        pos.set(k, { x: xOf(center) + STACK_INDENT, y: yOf(depth) + NODE_H + 28 + i * STACK_H });
      });
    } else {
      const centers = kids.map((k) => place(k, depth + 1));
      center = (centers[0] + centers[centers.length - 1]) / 2;
    }
    pos.set(id, { x: xOf(center), y: yOf(depth) });
    return center;
  };

  for (const r of roots) {
    place(r, 0);
    nextSlot += 0.5; // small gap between disconnected trees
  }
  // Cycles not reached from a root: lay them out as extra trees.
  for (const n of nodes) if (!visited.has(n.id)) place(n.id, 0);
  return { pos, stacked };
}

// ---------------------------------------------------------------------------
// Node
// ---------------------------------------------------------------------------

function TraceNodeCard({ data }: NodeProps<TraceRFNode>) {
  const n = data.node;
  const meta = TYPE_META[n.type] ?? TYPE_META.event;
  const Icon = meta.icon;
  const isError = n.status === 'error';
  return (
    <NodeStatusIndicator status={isError ? 'error' : 'initial'}>
      <BaseNode
        className={cn(
          'w-[210px] cursor-pointer border-l-4 text-xs',
          isError && 'border-red-400 bg-red-50 dark:bg-red-950/30',
          data.selected && 'ring-2 ring-primary',
        )}
        style={{ borderLeftColor: isError ? undefined : meta.hex }}
      >
        <Handle
          id={data.stacked ? 'left' : 'top'}
          type="target"
          position={data.stacked ? Position.Left : Position.Top}
          className="!size-1.5 !min-h-0 !min-w-0 !border-0 !bg-muted-foreground/50"
        />
        <BaseNodeHeader className="px-2.5 pt-2 pb-0">
          <span
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded',
              meta.className,
            )}
          >
            <Icon className="size-3" />
          </span>
          <BaseNodeHeaderTitle className="truncate text-xs" title={n.name}>
            {n.name}
          </BaseNodeHeaderTitle>
          {isError && <CircleAlertIcon className="size-3.5 shrink-0 text-red-500" />}
        </BaseNodeHeader>
        <BaseNodeContent className="gap-1 px-2.5 pt-1.5 pb-2">
          <div className="flex items-center gap-1 truncate text-muted-foreground">
            {n.agent ? (
              <>
                <span
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ background: agentColor(n.agent) }}
                />
                <span className="truncate">{agentLabel(n.agent)}</span>
              </>
            ) : (
              <span>{meta.label}</span>
            )}
          </div>
          {n.model && (
            <div className="flex items-center gap-1 truncate text-muted-foreground">
              <BotIcon className="size-3 shrink-0" />
              <span className="truncate font-mono text-[10px]">{n.model}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-1 tabular-nums">
            <span className="font-medium">{formatDuration(n.latency_ms)}</span>
            {n.tokens_in || n.tokens_out ? (
              <span className="text-muted-foreground">
                {formatTokens(n.tokens_in, n.tokens_out)}
              </span>
            ) : null}
            {n.cost_usd ? <span className="font-medium">{formatCost(n.cost_usd)}</span> : null}
          </div>
        </BaseNodeContent>
        <Handle
          id="bottom"
          type="source"
          position={Position.Bottom}
          className="!size-1.5 !min-h-0 !min-w-0 !border-0 !bg-muted-foreground/50"
        />
        <Handle
          id="stack"
          type="source"
          position={Position.Bottom}
          style={{ left: 14 }}
          className="!size-1.5 !min-h-0 !min-w-0 !border-0 !bg-muted-foreground/50"
        />
      </BaseNode>
    </NodeStatusIndicator>
  );
}

const nodeTypes = { trace: TraceNodeCard };

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function TraceGraphView({ graph, className }: { graph: TraceGraph; className?: string }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = graph.nodes.find((n) => n.id === selectedId) ?? null;

  const { nodes, edges } = useMemo(() => {
    const { pos, stacked } = layoutTree(graph.nodes);
    const ids = new Set(graph.nodes.map((n) => n.id));
    const rfNodes: TraceRFNode[] = graph.nodes.map((n) => ({
      id: n.id,
      type: 'trace',
      position: pos.get(n.id) ?? { x: 0, y: 0 },
      data: { node: n, selected: n.id === selectedId, stacked: stacked.has(n.id) },
      draggable: false,
      connectable: false,
    }));
    const rfEdges: Edge[] = graph.nodes
      .filter((n) => n.parent_id && ids.has(n.parent_id))
      .map((n) => ({
        id: `${n.parent_id}->${n.id}`,
        source: n.parent_id as string,
        target: n.id,
        sourceHandle: stacked.has(n.id) ? 'stack' : 'bottom',
        targetHandle: stacked.has(n.id) ? 'left' : 'top',
        type: 'smoothstep',
        style: {
          stroke: n.status === 'error' ? '#f87171' : 'var(--color-muted-foreground)',
          strokeOpacity: 0.6,
        },
      }));
    return { nodes: rfNodes, edges: rfEdges };
  }, [graph.nodes, selectedId]);

  const totals = useMemo(() => {
    let cost = 0;
    let tin = 0;
    let tout = 0;
    let errors = 0;
    for (const n of graph.nodes) {
      cost += n.cost_usd ?? 0;
      tin += n.tokens_in ?? 0;
      tout += n.tokens_out ?? 0;
      if (n.status === 'error') errors += 1;
    }
    const root = graph.nodes.find((n) => !n.parent_id);
    return { cost, tin, tout, errors, latency: root?.latency_ms ?? 0 };
  }, [graph.nodes]);

  if (!graph.nodes.length) {
    return (
      <EmptyState
        className={className}
        title="Trace vide"
        description="Aucune observation Langfuse pour cette exécution pour l’instant."
      />
    );
  }

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TraceLegend />
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span>{graph.nodes.length} observations</span>
          <span>·</span>
          <span>{formatDuration(totals.latency)}</span>
          <span>·</span>
          <span>{formatTokens(totals.tin, totals.tout)} tokens</span>
          <span>·</span>
          <span>{formatCost(totals.cost)}</span>
          {totals.errors > 0 && (
            <Badge variant="destructive">
              {totals.errors} erreur{totals.errors > 1 ? 's' : ''}
            </Badge>
          )}
          <Button asChild variant="outline" size="sm">
            <a href={graph.langfuse_trace_url} target="_blank" rel="noopener noreferrer">
              <ExternalLinkIcon />
              Trace complète
            </a>
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row">
        <div className="h-[560px] min-w-0 flex-1 overflow-hidden rounded-lg border bg-muted/20">
          <ReactFlow<TraceRFNode, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.12 }}
            minZoom={0.15}
            nodesConnectable={false}
            nodesDraggable={false}
            proOptions={{ hideAttribution: true }}
            onNodeClick={(_, node) => setSelectedId(node.id)}
            onPaneClick={() => setSelectedId(null)}
          >
            <Background gap={24} size={1} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>

        <aside className="w-full shrink-0 rounded-lg border p-4 lg:w-80">
          {selected ? (
            <TraceNodeDetail node={selected} onClose={() => setSelectedId(null)} />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 py-8 text-center text-sm text-muted-foreground">
              <FolderTreeIcon className="size-6" />
              <p>
                Cliquez sur un nœud pour voir son détail (agent, modèle, latence, tokens, coût) et
                l’ouvrir dans Langfuse.
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

export function TraceLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {(Object.keys(TYPE_META) as TraceType[]).map((t) => {
        const m = TYPE_META[t];
        const Icon = m.icon;
        return (
          <span key={t} className="inline-flex items-center gap-1">
            <span className={cn('flex size-4 items-center justify-center rounded', m.className)}>
              <Icon className="size-2.5" />
            </span>
            {m.label}
          </span>
        );
      })}
      <span className="inline-flex items-center gap-1">
        <span className="size-3 rounded-sm border-2 border-red-400" />
        Erreur
      </span>
    </div>
  );
}

function TraceNodeDetail({ node, onClose }: { node: TraceNode; onClose: () => void }) {
  const meta = TYPE_META[node.type] ?? TYPE_META.event;
  const rows: [string, ReactNode][] = [
    ['Type', meta.label],
    [
      'Statut',
      node.status === 'error' ? <span className="font-medium text-red-600">erreur</span> : 'ok',
    ],
    ['Agent', node.agent ? `${agentLabel(node.agent)} (${node.agent})` : '—'],
    ['Modèle', node.model ? <span className="font-mono text-xs">{node.model}</span> : '—'],
    ['Latence', formatDuration(node.latency_ms)],
    ['Tokens entrée', node.tokens_in != null ? node.tokens_in.toLocaleString('fr-FR') : '—'],
    ['Tokens sortie', node.tokens_out != null ? node.tokens_out.toLocaleString('fr-FR') : '—'],
    ['Coût', node.cost_usd != null ? formatCost(node.cost_usd) : '—'],
    [
      'Identifiant',
      <span key="id" className="font-mono text-xs break-all">
        {node.id}
      </span>,
    ],
    [
      'Parent',
      node.parent_id ? (
        <span className="font-mono text-xs break-all">{node.parent_id}</span>
      ) : (
        '— (racine)'
      ),
    ],
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span
            className={cn(
              'mb-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]',
              meta.className,
            )}
          >
            <meta.icon className="size-3" />
            {meta.label}
          </span>
          <h3 className="font-semibold break-words">{node.name}</h3>
        </div>
        <Button variant="ghost" size="icon" className="size-7 shrink-0" onClick={onClose}>
          <XIcon />
          <span className="sr-only">Fermer</span>
        </Button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 text-right tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <Button asChild className="w-full">
        <a href={node.langfuse_url} target="_blank" rel="noopener noreferrer">
          <ExternalLinkIcon />
          Voir dans Langfuse
        </a>
      </Button>
    </div>
  );
}
