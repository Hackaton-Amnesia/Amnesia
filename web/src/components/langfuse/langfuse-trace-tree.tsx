'use client';

// Live Langfuse trace tree (React Flow). Built from parentObservationId; parents that were never
// exported (OTel context of the backend) are replaced by one synthetic root per trace. Nodes are
// colored by type (left border) and by agent (dot + AgentBadge). Click -> side detail.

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
import { BotIcon, CircleAlertIcon, ExternalLinkIcon, FolderTreeIcon, GitBranchIcon, XIcon } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';

import { BaseNode, BaseNodeContent, BaseNodeHeader, BaseNodeHeaderTitle } from '@/components/base-node';
import { AgentBadge } from '@/components/decision-inspector/agent-badge';
import { NodeStatusIndicator } from '@/components/node-status-indicator';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { formatClock, formatInt, formatLatency, formatLfCost, formatTokens, shortId } from './lf-format';
import { appAgentId, isErrorObservation, type LfObservation } from './model';
import { LangfuseEmpty, TypeLegend, lfAgentHex, typeMeta } from './shared';

// ---------------------------------------------------------------------------
// Graph model
// ---------------------------------------------------------------------------

interface TreeItem {
  id: string;
  parentId: string | null;
  startTime: string;
  obs: LfObservation | null; // null = synthetic trace root
  traceId: string;
}

const NODE_W = 220;
const NODE_H = 116;
const X_GAP = 40;
const Y_GAP = 60;
const STACK_INDENT = 28;
const STACK_H = 96;

function buildItems(observations: LfObservation[]): TreeItem[] {
  const ids = new Set(observations.map((o) => o.id));
  const orphansByTrace = new Map<string, number>();
  for (const o of observations) {
    if (!o.parentObservationId || !ids.has(o.parentObservationId)) {
      orphansByTrace.set(o.traceId, (orphansByTrace.get(o.traceId) ?? 0) + 1);
    }
  }
  const multiTrace = orphansByTrace.size > 1;
  const items: TreeItem[] = [];
  for (const [traceId, n] of orphansByTrace) {
    // A synthetic root groups the top-level observations of a trace (several roots, or several traces).
    if (n > 1 || multiTrace) {
      const first = observations.filter((o) => o.traceId === traceId).map((o) => o.startTime).sort()[0] ?? '';
      items.push({ id: `trace:${traceId}`, parentId: null, startTime: first, obs: null, traceId });
    }
  }
  const synthetic = new Set(items.map((i) => i.traceId));
  for (const o of observations) {
    const hasParent = o.parentObservationId && ids.has(o.parentObservationId) && o.parentObservationId !== o.id;
    items.push({
      id: o.id,
      parentId: hasParent ? o.parentObservationId : synthetic.has(o.traceId) ? `trace:${o.traceId}` : null,
      startTime: o.startTime,
      obs: o,
      traceId: o.traceId,
    });
  }
  return items;
}

/** Tidy top-down tree; all-leaf children are stacked vertically under their parent. */
function layout(items: TreeItem[]): { pos: Map<string, { x: number; y: number }>; stacked: Set<string> } {
  const children = new Map<string, TreeItem[]>();
  const roots: TreeItem[] = [];
  for (const it of items) {
    if (it.parentId) children.set(it.parentId, [...(children.get(it.parentId) ?? []), it]);
    else roots.push(it);
  }
  for (const list of children.values()) list.sort((a, b) => a.startTime.localeCompare(b.startTime));
  roots.sort((a, b) => a.startTime.localeCompare(b.startTime));

  const pos = new Map<string, { x: number; y: number }>();
  const stacked = new Set<string>();
  const visited = new Set<string>();
  let slot = 0;
  const xOf = (s: number) => s * (NODE_W + X_GAP);
  const yOf = (d: number) => d * (NODE_H + Y_GAP);

  const place = (id: string, depth: number): number => {
    visited.add(id);
    const kids = (children.get(id) ?? []).filter((k) => !visited.has(k.id));
    const allLeaves = kids.every((k) => !(children.get(k.id) ?? []).length);
    let center: number;
    if (!kids.length) {
      center = slot;
      slot += 1;
    } else if (allLeaves && depth > 0) {
      center = slot;
      slot += 1;
      kids.forEach((k, i) => {
        visited.add(k.id);
        stacked.add(k.id);
        pos.set(k.id, { x: xOf(center) + STACK_INDENT, y: yOf(depth) + NODE_H + 28 + i * STACK_H });
      });
    } else {
      const centers = kids.map((k) => place(k.id, depth + 1));
      center = (centers[0] + centers[centers.length - 1]) / 2;
    }
    pos.set(id, { x: xOf(center), y: yOf(depth) });
    return center;
  };
  for (const r of roots) {
    place(r.id, 0);
    slot += 0.5;
  }
  for (const it of items) if (!visited.has(it.id)) place(it.id, 0);
  return { pos, stacked };
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

type LfNodeData = { item: TreeItem; selected: boolean; stacked: boolean; traceStats?: TraceStats };
type LfRFNode = Node<LfNodeData, 'lf'>;

interface TraceStats {
  n: number;
  durationMs: number;
  url: string | null;
}

const handleCls = '!size-1.5 !min-h-0 !min-w-0 !border-0 !bg-muted-foreground/50';

function LfNodeCard({ data }: NodeProps<LfRFNode>) {
  const { item, stacked, selected } = data;
  const o = item.obs;
  if (!o) {
    const st = data.traceStats;
    return (
      <BaseNode className={cn('w-[220px] cursor-pointer border-dashed text-xs', selected && 'ring-2 ring-primary')}>
        <BaseNodeHeader className="px-2.5 pt-2 pb-0">
          <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted">
            <GitBranchIcon className="size-3" />
          </span>
          <BaseNodeHeaderTitle className="truncate text-xs">Trace {shortId(item.traceId)}</BaseNodeHeaderTitle>
        </BaseNodeHeader>
        <BaseNodeContent className="gap-1 px-2.5 pt-1.5 pb-2 text-muted-foreground">
          <span>Racine Langfuse (spans parents non exportés)</span>
          {st && (
            <span className="tabular-nums">
              {st.n} observations · {formatLatency(st.durationMs)}
            </span>
          )}
        </BaseNodeContent>
        <Handle id="bottom" type="source" position={Position.Bottom} className={handleCls} />
        <Handle id="stack" type="source" position={Position.Bottom} style={{ left: 14 }} className={handleCls} />
      </BaseNode>
    );
  }
  const meta = typeMeta(o);
  const isError = isErrorObservation(o);
  const agentHex = lfAgentHex(o.agent);
  return (
    <NodeStatusIndicator status={isError ? 'error' : 'initial'}>
      <BaseNode
        className={cn(
          'w-[220px] cursor-pointer border-l-4 text-xs',
          isError && 'border-red-400 bg-red-50 dark:bg-red-950/30',
          selected && 'ring-2 ring-primary',
        )}
        style={{ borderLeftColor: isError ? undefined : meta.hex }}
      >
        <Handle
          id={stacked ? 'left' : 'top'}
          type="target"
          position={stacked ? Position.Left : Position.Top}
          className={handleCls}
        />
        <BaseNodeHeader className="px-2.5 pt-2 pb-0">
          <span className={cn('flex size-5 shrink-0 items-center justify-center rounded', meta.className)}>
            <meta.icon className="size-3" />
          </span>
          <BaseNodeHeaderTitle className="truncate text-xs" title={o.name}>
            {o.name}
          </BaseNodeHeaderTitle>
          {isError && <CircleAlertIcon className="size-3.5 shrink-0 text-red-500" />}
        </BaseNodeHeader>
        <BaseNodeContent className="gap-1 px-2.5 pt-1.5 pb-2">
          <div className="flex items-center gap-1 truncate text-muted-foreground">
            <span className="size-1.5 shrink-0 rounded-full" style={{ background: agentHex }} />
            <span className="truncate">{o.agent ?? meta.label}</span>
            <span className="ml-auto shrink-0 text-[10px] uppercase">{o.type.toLowerCase()}</span>
          </div>
          {o.model && (
            <div className="flex items-center gap-1 truncate text-muted-foreground">
              <BotIcon className="size-3 shrink-0" />
              <span className="truncate font-mono text-[10px]">{o.model}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-1 tabular-nums">
            <span className="font-medium">{formatLatency(o.latencyMs)}</span>
            {o.inputTokens || o.outputTokens ? (
              <span className="text-muted-foreground">{formatTokens(o.inputTokens, o.outputTokens)}</span>
            ) : null}
            {o.totalCost ? <span className="font-medium">{formatLfCost(o.totalCost)}</span> : null}
          </div>
        </BaseNodeContent>
        <Handle id="bottom" type="source" position={Position.Bottom} className={handleCls} />
        <Handle id="stack" type="source" position={Position.Bottom} style={{ left: 14 }} className={handleCls} />
      </BaseNode>
    </NodeStatusIndicator>
  );
}

const nodeTypes = { lf: LfNodeCard };

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function LangfuseTraceTree({
  observations,
  traceUrlFor,
  className,
  height = 560,
}: {
  observations: LfObservation[];
  /** Deep link for a whole trace (synthetic root nodes). */
  traceUrlFor?: (traceId: string) => string | null;
  className?: string;
  height?: number;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = observations.find((o) => o.id === selectedId) ?? null;

  const { nodes, edges } = useMemo(() => {
    const items = buildItems(observations);
    const { pos, stacked } = layout(items);
    const stats = new Map<string, TraceStats>();
    for (const it of items) {
      if (it.obs) continue;
      const obs = observations.filter((o) => o.traceId === it.traceId);
      const t0 = Math.min(...obs.map((o) => new Date(o.startTime).getTime()));
      const t1 = Math.max(...obs.map((o) => new Date(o.endTime ?? o.startTime).getTime()));
      stats.set(it.id, { n: obs.length, durationMs: t1 - t0, url: traceUrlFor?.(it.traceId) ?? null });
    }
    const rfNodes: LfRFNode[] = items.map((it) => ({
      id: it.id,
      type: 'lf',
      position: pos.get(it.id) ?? { x: 0, y: 0 },
      data: { item: it, selected: it.id === selectedId, stacked: stacked.has(it.id), traceStats: stats.get(it.id) },
      draggable: false,
      connectable: false,
    }));
    const rfEdges: Edge[] = items
      .filter((it) => it.parentId)
      .map((it) => {
        const err = it.obs ? isErrorObservation(it.obs) : false;
        return {
          id: `${it.parentId}->${it.id}`,
          source: it.parentId as string,
          target: it.id,
          sourceHandle: stacked.has(it.id) ? 'stack' : 'bottom',
          targetHandle: stacked.has(it.id) ? 'left' : 'top',
          type: 'smoothstep',
          style: { stroke: err ? '#f87171' : 'var(--color-muted-foreground)', strokeOpacity: 0.6 },
        };
      });
    return { nodes: rfNodes, edges: rfEdges };
  }, [observations, selectedId, traceUrlFor]);

  const totals = useMemo(() => {
    let cost = 0;
    let tin = 0;
    let tout = 0;
    let errors = 0;
    for (const o of observations) {
      cost += o.totalCost ?? 0;
      tin += o.inputTokens;
      tout += o.outputTokens;
      if (isErrorObservation(o)) errors += 1;
    }
    return { cost, tin, tout, errors };
  }, [observations]);

  if (!observations.length) return <LangfuseEmpty className={className} />;

  const selectedTrace = selectedId?.startsWith('trace:') ? selectedId.slice(6) : null;

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TypeLegend />
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span>{observations.length} observations</span>
          <span>·</span>
          <span>{formatTokens(totals.tin, totals.tout)} tokens</span>
          <span>·</span>
          <span>{formatLfCost(totals.cost)}</span>
          {totals.errors > 0 && (
            <Badge variant="destructive">
              {totals.errors} erreur{totals.errors > 1 ? 's' : ''}
            </Badge>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-3 lg:flex-row">
        <div className="min-w-0 flex-1 overflow-hidden rounded-lg border bg-muted/20" style={{ height }}>
          <ReactFlow<LfRFNode, Edge>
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
        <aside className="w-full shrink-0 overflow-y-auto rounded-lg border p-4 lg:w-96" style={{ maxHeight: height }}>
          {selected ? (
            <LangfuseObservationDetail observation={selected} onClose={() => setSelectedId(null)} />
          ) : selectedTrace ? (
            <div className="flex flex-col gap-3 text-sm">
              <h3 className="font-semibold">Trace {selectedTrace}</h3>
              <p className="text-muted-foreground">
                Racine synthétique : les spans parents de ces observations n’ont pas été exportés vers Langfuse.
              </p>
              {traceUrlFor?.(selectedTrace) && (
                <Button asChild className="w-full">
                  <a href={traceUrlFor(selectedTrace) ?? '#'} target="_blank" rel="noopener noreferrer">
                    <ExternalLinkIcon />
                    Voir la trace dans Langfuse
                  </a>
                </Button>
              )}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 py-8 text-center text-sm text-muted-foreground">
              <FolderTreeIcon className="size-6" />
              <p>Cliquez sur un nœud : entrée / sortie, modèle, tokens, coût, statut, et lien vers Langfuse.</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail panel (also usable standalone, e.g. from the timeline)
// ---------------------------------------------------------------------------

export function LangfuseObservationDetail({
  observation: o,
  onClose,
}: {
  observation: LfObservation;
  onClose?: () => void;
}) {
  const meta = typeMeta(o);
  const isError = isErrorObservation(o);
  const agentId = appAgentId(o.agent);
  const rows: [string, ReactNode][] = [
    ['Type', `${meta.label} (${o.type})`],
    [
      'Statut',
      isError ? (
        <span className="font-medium text-red-600">erreur</span>
      ) : o.level === 'WARNING' ? (
        <span className="font-medium text-amber-600">avertissement</span>
      ) : (
        'ok'
      ),
    ],
    ['Agent', agentId ? <AgentBadge key="a" agent={agentId} /> : '—'],
    ['Modèle', o.model ? <span className="font-mono text-xs">{o.model}</span> : '—'],
    ['Début', formatClock(o.startTime)],
    ['Latence', formatLatency(o.latencyMs)],
    ['Tokens entrée', o.inputTokens ? formatInt(o.inputTokens) : '—'],
    ['Tokens sortie', o.outputTokens ? formatInt(o.outputTokens) : '—'],
    ['Coût entrée', formatLfCost(o.inputCost)],
    ['Coût sortie', formatLfCost(o.outputCost)],
    ['Coût total', formatLfCost(o.totalCost)],
    ['Observation', <span key="id" className="font-mono text-xs break-all">{o.id}</span>],
    ['Trace', <span key="t" className="font-mono text-xs break-all">{o.traceId}</span>],
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className={cn('mb-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]', meta.className)}>
            <meta.icon className="size-3" />
            {meta.label}
          </span>
          <h3 className="font-semibold break-words">{o.name}</h3>
        </div>
        {onClose && (
          <Button variant="ghost" size="icon" className="size-7 shrink-0" onClick={onClose}>
            <XIcon />
            <span className="sr-only">Fermer</span>
          </Button>
        )}
      </div>
      {o.statusMessage && (
        <p className={cn('rounded border px-2 py-1 text-xs', isError ? 'border-red-300 text-red-700 dark:text-red-300' : 'text-muted-foreground')}>
          {o.statusMessage}
        </p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="flex min-w-0 justify-end text-right tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <IoBlock label="Entrée" text={o.input} truncated={o.inputTruncated} />
      <IoBlock label="Sortie" text={o.output} truncated={o.outputTruncated} />
      {o.modelParameters && <IoBlock label="Paramètres du modèle" text={JSON.stringify(o.modelParameters, null, 2)} />}
      {o.metadata && <IoBlock label="Métadonnées" text={JSON.stringify(o.metadata, null, 2)} />}
      {o.url && (
        <Button asChild className="w-full">
          <a href={o.url} target="_blank" rel="noopener noreferrer">
            <ExternalLinkIcon />
            Voir dans Langfuse
          </a>
        </Button>
      )}
    </div>
  );
}

function IoBlock({ label, text, truncated }: { label: string; text: string | null; truncated?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
        <span>{label}</span>
        {truncated && <span className="font-normal">tronqué à 2 Ko</span>}
      </div>
      {text ? (
        <pre className="max-h-56 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[11px] leading-snug break-words whitespace-pre-wrap">
          {text}
        </pre>
      ) : (
        <span className="text-xs text-muted-foreground">—</span>
      )}
    </div>
  );
}
