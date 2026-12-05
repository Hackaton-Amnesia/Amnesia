'use client';

// /graphe — who decided what, why, and what happened, as round nodes and arrows.
// Two layouts of the same data: « Réseau logistique » (stores + decision arrows, d3-force) and
// « Chaîne de décision » (agent hierarchy left → right). Shared filters, replay, inspector.

import { ReactFlowProvider } from '@xyflow/react';
import { NetworkIcon, WorkflowIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';

import { useRunContext } from '@/components/providers/run-context';
import { StatusBadge } from '@/components/shared/badges';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useAgentCalls, useFlowGraph, useTraceGraph } from '@/hooks/queries';
import { deriveFlowGraph } from '@/lib/adapters';

import { buildChain, chainLayoutKey, computeChainLayout } from './build-chain';
import { buildNetwork, computeNetworkLayout, networkLayoutKey } from './build-network';
import { GraphCanvas } from './graph-canvas';
import type { GraphInteraction } from './graph-elements';
import type { GraphSpec, NodeEntity, SpecNode } from './graph-types';
import { DecisionInspector } from './inspector';
import { GraphLegend } from './legend';
import {
  CHAIN_IDS,
  DEFAULT_FILTERS,
  buildDecisions,
  buildReplay,
  buildSignals,
  frameAt,
  frameStatus,
  matchesFilters,
  stageOf,
  stateAgentOrder,
  type Filters,
  type GraphMode,
} from './model';
import { NodeCard } from './node-card';
import { FilterBar, ReplayBar } from './toolbar';

// ---------------------------------------------------------------------------
// Replay state
// ---------------------------------------------------------------------------

interface ReplayState {
  step: number | null;
  playing: boolean;
}
type ReplayAction =
  | { type: 'start' }
  | { type: 'tick'; total: number }
  | { type: 'pause' }
  | { type: 'resume'; total: number }
  | { type: 'seek'; step: number }
  | { type: 'showAll' };

function replayReducer(s: ReplayState, a: ReplayAction): ReplayState {
  switch (a.type) {
    case 'start':
      return { step: 0, playing: true };
    case 'tick': {
      const next = (s.step ?? 0) + 1;
      return next >= a.total ? { step: a.total, playing: false } : { step: next, playing: true };
    }
    case 'pause':
      return { ...s, playing: false };
    case 'resume':
      return { step: s.step !== null && s.step < a.total ? s.step : 0, playing: true };
    case 'seek':
      return { step: a.step, playing: false };
    case 'showAll':
      return { step: null, playing: false };
  }
}

const REPLAY_MS = 1400;

// ---------------------------------------------------------------------------
// Wide screen detection (right panel ≥ 1280 px, sheet below)
// ---------------------------------------------------------------------------

const WIDE_QUERY = '(min-width: 1280px)';
function subscribeWide(cb: () => void) {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}
function useWide(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true,
  );
}

// ---------------------------------------------------------------------------
// Neighbourhood highlight
// ---------------------------------------------------------------------------

function neighbourhood(spec: GraphSpec, nodeIds: string[], edgeIds: string[] = []) {
  const nodes = new Set(nodeIds);
  const edges = new Set(edgeIds);
  for (const e of spec.edges) {
    if (edges.has(e.id)) {
      nodes.add(e.source);
      nodes.add(e.target);
    }
  }
  for (const e of spec.edges) {
    if (nodeIds.includes(e.source) || nodeIds.includes(e.target)) {
      edges.add(e.id);
      nodes.add(e.source);
      nodes.add(e.target);
    }
  }
  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// Explorer
// ---------------------------------------------------------------------------

const CHAIN_STEPS = [
  '1. Prévision',
  '2. Risques détectés',
  '3. Propositions des agents',
  '4. Signature humaine',
  '5. Commandes du superviseur',
  '6. Signature',
  '7. Bac à sable : exécuté sans effet réel',
];

export function GraphExplorer() {
  const { runId, run, isLoading, error, hrefWithRun } = useRunContext();
  const flow = useFlowGraph(runId);
  const calls = useAgentCalls(runId);
  const trace = useTraceGraph(runId);
  const wide = useWide();

  const [mode, setMode] = useState<GraphMode>('network');
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [selectedActionId, setSelectedActionId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdge] = useState<string | null>(null);
  const [replay, dispatch] = useReducer(replayReducer, { step: null, playing: false });

  const decisions = useMemo(() => buildDecisions(run), [run]);
  const signals = useMemo(() => buildSignals(run), [run]);
  const events = useMemo(() => buildReplay(run, decisions, signals), [run, decisions, signals]);
  const step = replay.step === null ? null : Math.min(replay.step, events.length);
  const frame = useMemo(() => frameAt(events, step), [events, step]);

  useEffect(() => {
    if (!replay.playing) return;
    const t = setInterval(() => dispatch({ type: 'tick', total: events.length }), REPLAY_MS);
    return () => clearInterval(t);
  }, [replay.playing, events.length]);

  const flowNodes = useMemo(
    () => flow.data?.nodes ?? (run ? deriveFlowGraph(run).nodes : []),
    [flow.data, run],
  );
  const states = useMemo(() => (run ? stateAgentOrder(run, decisions) : []), [run, decisions]);

  const netKey = useMemo(() => networkLayoutKey(flowNodes, decisions), [flowNodes, decisions]);
  const netLayout = useMemo(
    () => computeNetworkLayout(flowNodes, decisions),
    [flowNodes, decisions],
  );
  const chainKey = useMemo(
    () => chainLayoutKey(decisions, signals, states),
    [decisions, signals, states],
  );
  const chainLayout = useMemo(
    () => computeChainLayout(decisions, signals, states),
    [decisions, signals, states],
  );

  const fullFrame = useMemo(() => frameAt(events, null), [events]);
  const spec = useMemo<GraphSpec>(() => {
    if (!run) return { nodes: [], edges: [] };
    const build = (f: typeof frame) =>
      mode === 'network'
        ? buildNetwork({ flowNodes, decisions, frame: f, filters, layout: netLayout })
        : buildChain({
            run,
            decisions,
            signals,
            calls: calls.data,
            frame: f,
            filters,
            layout: chainLayout,
          });
    const current = build(frame);
    if (!frame.revealed) return current;
    // Replay: what is not revealed yet stays as a faint placeholder (stable viewport for the video).
    const full = build(fullFrame);
    const nodes = new Map(current.nodes.map((n) => [n.id, n]));
    const edges = new Map(current.edges.map((e) => [e.id, e]));
    return {
      nodes: full.nodes.map((n) => nodes.get(n.id) ?? { ...n, data: { ...n.data, ghost: true } }),
      edges: full.edges.map((e) => edges.get(e.id) ?? { ...e, data: { ...e.data, ghost: true } }),
    };
  }, [
    mode,
    run,
    flowNodes,
    decisions,
    signals,
    calls.data,
    frame,
    fullFrame,
    filters,
    netLayout,
    chainLayout,
  ]);

  const shownCount = useMemo(
    () =>
      decisions.filter((d) => {
        const s = frameStatus(frame, d);
        return s !== null && matchesFilters(d, s, filters);
      }).length,
    [decisions, frame, filters],
  );
  const agents = useMemo(() => [...new Set(decisions.map((d) => d.agent))].sort(), [decisions]);

  const highlight = useMemo(() => {
    if (selectedNodeId && spec.nodes.some((n) => n.id === selectedNodeId))
      return neighbourhood(spec, [selectedNodeId]);
    if (selectedActionId) {
      const nodeId = CHAIN_IDS.decision(selectedActionId);
      if (mode === 'chain' && spec.nodes.some((n) => n.id === nodeId))
        return neighbourhood(spec, [nodeId]);
      const edgeId = `dec_${selectedActionId}`;
      if (spec.edges.some((e) => e.id === edgeId)) return neighbourhood(spec, [], [edgeId]);
    }
    return null;
  }, [spec, selectedNodeId, selectedActionId, mode]);

  const onDecision = useCallback((id: string) => {
    setSelectedActionId(id);
    setSelectedNodeId(null);
  }, []);

  const interaction = useMemo<GraphInteraction>(
    () => ({
      highlight,
      selectedNodeId,
      selectedActionId,
      focusNodeId: frame.focusActionId ? null : frame.focusNodeId,
      focusActionId: frame.focusActionId,
      hoveredEdgeId,
      setHoveredEdge,
      onDecision,
    }),
    [
      highlight,
      selectedNodeId,
      selectedActionId,
      frame.focusActionId,
      frame.focusNodeId,
      hoveredEdgeId,
      onDecision,
    ],
  );

  const onNodeClick = useCallback((n: SpecNode) => {
    if (n.data.entity.type === 'decision') {
      setSelectedActionId(n.data.entity.actionId);
      setSelectedNodeId(null);
      return;
    }
    setSelectedNodeId((cur) => (cur === n.id ? null : n.id));
    setSelectedActionId(null);
  }, []);

  const selectedEntity: NodeEntity | null = selectedNodeId
    ? (spec.nodes.find((n) => n.id === selectedNodeId)?.data.entity ?? null)
    : null;

  // --- States ---------------------------------------------------------------
  if (isLoading || (!runId && !error)) {
    return <LoadingState label="Chargement de l’exécution…" rows={4} />;
  }
  if (error && !run) {
    return <ErrorState title="Impossible de charger l’exécution" error={error} />;
  }
  if (!run) {
    return (
      <EmptyState
        title="Aucune exécution"
        description="Lancez une exécution depuis la vue Logistique pour voir les agents décider."
      />
    );
  }

  const fitKey = `${mode}|${filters.state}|${spec.nodes.length > 0}|${wide && !!selectedActionId}`;
  const forecastStage = stageOf(run, 'forecast');
  const agentStage = stageOf(run, 'agents');
  const notice =
    decisions.length === 0
      ? run.status === 'forecasting' || run.status === 'state_planning'
        ? 'Les agents travaillent : leurs décisions apparaîtront ici.'
        : 'Aucune décision dans cette exécution.'
      : shownCount === 0
        ? frame.revealed
          ? null
          : 'Aucune décision ne correspond aux filtres.'
        : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="flex flex-wrap items-center gap-3 text-2xl font-semibold tracking-tight">
            Graphe des décisions <StatusBadge status={run.status} />
            {(forecastStage === 'stub' || agentStage === 'stub') && (
              <span className="rounded-full bg-amber-500 px-2.5 py-0.5 text-sm font-bold text-white">
                démonstration
              </span>
            )}
          </h1>
          <p className="text-base text-muted-foreground">
            Qui a décidé quoi, pourquoi, et ce qui s’est passé. Cliquez une décision pour l’ouvrir,
            un nœud pour isoler son voisinage.
          </p>
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          spacing={0}
          value={mode}
          onValueChange={(v) => {
            if (v) {
              setMode(v as GraphMode);
              setSelectedNodeId(null);
            }
          }}
          aria-label="Disposition du graphe"
        >
          <ToggleGroupItem
            value="network"
            className="h-10 px-4 text-base data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
          >
            <NetworkIcon /> Réseau logistique
          </ToggleGroupItem>
          <ToggleGroupItem
            value="chain"
            className="h-10 px-4 text-base data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
          >
            <WorkflowIcon /> Chaîne de décision
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {run.error && <ErrorState title="Le moteur a signalé une erreur" error={run.error} />}

      <FilterBar
        filters={filters}
        onChange={setFilters}
        agents={agents}
        counts={{ shown: shownCount, total: decisions.length }}
      />
      <ReplayBar
        events={events}
        step={step}
        playing={replay.playing}
        onStart={() => {
          dispatch({ type: 'start' });
          setSelectedNodeId(null);
        }}
        onPause={() => dispatch({ type: 'pause' })}
        onResume={() => dispatch({ type: 'resume', total: events.length })}
        onSeek={(s) => dispatch({ type: 'seek', step: s })}
        onShowAll={() => dispatch({ type: 'showAll' })}
      />

      <div className="flex flex-col gap-1.5">
        <p className="text-base text-foreground">
          {mode === 'network'
            ? 'Chaque flèche est une décision proposée par un agent : un transfert de stock entre deux magasins du même État, ou une commande au fournisseur. Épaisseur = quantité médiane. Survolez une flèche pour la lire en clair, cliquez pour voir pourquoi et décider.'
            : 'De gauche à droite : la prévision Timestral détecte un risque, l’agent d’État propose, un humain signe, le superviseur commande, rien ne part sans signature.'}
        </p>
        {mode === 'chain' && (
          <ol className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {CHAIN_STEPS.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        )}
      </div>

      <div className="flex gap-4">
        <div className="relative h-[calc(100svh-22rem)] min-h-[560px] min-w-0 flex-1 overflow-hidden rounded-lg border bg-card">
          {flow.isError && mode === 'network' && (
            <p className="absolute top-2 right-2 z-10 rounded bg-muted px-2 py-1 text-xs text-muted-foreground">
              Graphe dérivé de l’exécution (GET /graph indisponible)
            </p>
          )}
          <ReactFlowProvider>
            <GraphCanvas
              spec={spec}
              layoutKey={mode === 'network' ? netKey : chainKey}
              fitKey={fitKey}
              interaction={interaction}
              onNodeClick={onNodeClick}
              onPaneClick={() => {
                setSelectedNodeId(null);
                setSelectedActionId(null);
              }}
              exportTitle={`Amnesia · ${mode === 'network' ? 'Réseau logistique' : 'Chaîne de décision'} · ${run.run_id} (as_of ${run.as_of})`}
              exportFile={`amnesia-${mode === 'network' ? 'reseau' : 'chaine'}-${run.run_id}.png`}
              overlay={
                selectedEntity ? (
                  <NodeCard
                    entity={selectedEntity}
                    decisions={decisions}
                    trace={trace.data}
                    hrefWithRun={hrefWithRun}
                    onDecision={onDecision}
                    onClose={() => setSelectedNodeId(null)}
                  />
                ) : notice ? (
                  <div className="rounded-lg border bg-card/95 px-4 py-3 text-base font-medium shadow">
                    {notice}
                  </div>
                ) : null
              }
            />
          </ReactFlowProvider>
        </div>
        {wide && selectedActionId && (
          <aside className="w-[440px] shrink-0">
            <DecisionInspector
              actionId={selectedActionId}
              onClose={() => setSelectedActionId(null)}
              variant="panel"
            />
          </aside>
        )}
      </div>
      {!wide && (
        <DecisionInspector
          actionId={selectedActionId}
          onClose={() => setSelectedActionId(null)}
          variant="sheet"
        />
      )}

      <GraphLegend mode={mode} />
    </div>
  );
}
