'use client';

// LOGISTICIAN screen: national flow graph with decisions (demo steps 1, 4, 5).

import {
  ArrowRightIcon,
  BotIcon,
  CircleCheckIcon,
  InfoIcon,
  MousePointerClickIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';

import { PendingDecisionList } from '@/components/decisions/pending-decision-row';
import { DecisionInspector } from '@/components/decision-inspector';
import { FLOW_GRAPH_CAPTION, FlowGraphLegend, FlowGraphView } from '@/components/graph/flow-graph';
import { ImpactCard } from '@/components/overview/impact-card';
import { useRunContext } from '@/components/providers/run-context';
import { AlertSummary } from '@/components/shared/alert-summary';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { CurrentRunKpiCards } from '@/components/shared/run-kpi-cards-client';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { useFlowGraph } from '@/hooks/queries';
import { STATE_LABELS, deptLabel } from '@/lib/constants';
import type { Alert, FlowEdge, FlowGraph, FlowNode, Run } from '@/lib/types';
import { cn } from '@/lib/utils';

import { GraphFilters, type GraphFilterValue } from './graph-filters';
import { RunLauncher } from './run-launcher';
import { RunStepper } from './run-stepper';
import { StorePopover } from './store-popover';

export function LogistiqueView() {
  const { run, runId, isLoading, error, hrefWithRun } = useRunContext();
  const [filters, setFilters] = useState<GraphFilterValue>({ state: null, deptId: null });
  const [panelActionId, setPanelActionId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const graph = useFlowGraph(runId, {
    state: filters.state ?? undefined,
    dept_id: filters.deptId ?? undefined,
  });

  // Keep the last graph on screen while a new filter loads: the canvas stays mounted and
  // fitView animates to the new node set instead of flashing a skeleton.
  const [lastGraph, setLastGraph] = useState<FlowGraph | undefined>(undefined);
  if (graph.data && graph.data !== lastGraph) setLastGraph(graph.data);
  const shownGraph = graph.data ?? (runId && lastGraph ? lastGraph : undefined);

  const openAction = useCallback((actionId: string) => {
    setSelectedNodeId(null);
    setPanelActionId(actionId);
    setPanelOpen(true);
  }, []);
  const onEdgeClick = useCallback((e: FlowEdge) => openAction(e.action_id), [openAction]);
  const onNodeClick = useCallback((n: FlowNode) => {
    if (n.type !== 'store') return setSelectedNodeId(null);
    setSelectedNodeId((cur) => (cur === n.id ? null : n.id));
  }, []);
  const closePopover = useCallback(() => setSelectedNodeId(null), []);

  const edges = shownGraph?.edges;
  const renderNodePopover = useCallback(
    (n: FlowNode) => (
      <StorePopover
        node={n}
        edges={edges ?? []}
        href={hrefWithRun(`/magasins/${n.store_id ?? n.id}`)}
        onClose={closePopover}
      />
    ),
    [edges, hrefWithRun, closePopover],
  );

  const onAlert = useCallback((a: Alert) => {
    setSelectedNodeId(null);
    setFilters((f) => ({ ...f, state: f.state === a.state_id ? null : a.state_id }));
  }, []);

  const pendingCount = useMemo(
    () => run?.actions.filter((a) => a.status === 'pending').length ?? 0,
    [run?.actions],
  );

  if (error && !run) {
    return (
      <div className="flex flex-col gap-4">
        <ErrorState title="Impossible de charger l’exécution" error={error} />
        <Card>
          <CardContent>
            <RunLauncher />
          </CardContent>
        </Card>
      </div>
    );
  }
  if (isLoading && !run) return <LoadingState label="Chargement de l’exécution…" rows={3} />;
  if (!run) {
    return (
      <EmptyState
        title="Aucune exécution"
        description="Choisissez une date « aujourd’hui » rejouée et lancez une première exécution."
        action={<RunLauncher className="mt-2 justify-center" />}
      />
    );
  }

  const filterLabel = [
    filters.state ? STATE_LABELS[filters.state] : null,
    filters.deptId ? `rayon ${deptLabel(filters.deptId)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      {/* Run bar: stepper + launcher */}
      <Card size="sm">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Exécution du <span className="num">{run.as_of}</span>
          </CardTitle>
          <CardAction className="max-lg:col-start-1 max-lg:row-span-1 max-lg:row-start-3 max-lg:justify-self-start">
            <RunLauncher />
          </CardAction>
        </CardHeader>
        <CardContent>
          <RunStepper status={run.status} />
        </CardContent>
      </Card>

      {run.alerts.length > 0 ? (
        <AlertSummary alerts={run.alerts} activeState={filters.state} onSelect={onAlert} />
      ) : (
        run.status === 'forecasting' && (
          <p className="flex items-center gap-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
            <BotIcon className="size-4 animate-pulse" />
            La chaîne de prévision tourne : les alertes apparaîtront ici.
          </p>
        )
      )}

      {/* Pending decisions first: what the logistician has to sign. */}
      <Card className="min-w-0" size="sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            Décisions en attente
            <span
              className={cn(
                'num rounded-full px-2 py-0.5 text-sm',
                pendingCount
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground',
              )}
            >
              {pendingCount}
            </span>
          </CardTitle>
          <CardDescription>
            Proposées par les agents, rien ne part sans votre signature.
            {filterLabel ? ` Filtré : ${filterLabel}.` : ''}
          </CardDescription>
          <CardAction>
            <Link
              href={hrefWithRun('/carte')}
              className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
            >
              Tout voir sur la carte
              <ArrowRightIcon className="size-4" />
            </Link>
          </CardAction>
        </CardHeader>
        <CardContent>
          <PendingDecisionList
            state={filters.state ?? undefined}
            deptId={filters.deptId ?? undefined}
            onSelect={openAction}
            selectedActionId={panelOpen ? panelActionId : null}
            emptyTitle={emptyTitleFor(run)}
            emptyDescription={emptyDescriptionFor(run)}
          />
        </CardContent>
      </Card>

      <CurrentRunKpiCards />

      <ImpactCard run={run} />

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-lg">Flux proposés entre magasins</CardTitle>
          <CardDescription>{FLOW_GRAPH_CAPTION}</CardDescription>
          <CardAction className="max-md:col-start-1 max-md:row-span-1 max-md:row-start-3 max-md:justify-self-start">
            <GraphFilters
              value={filters}
              onChange={(v) => {
                setSelectedNodeId(null);
                setFilters(v);
              }}
            />
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <FlowGraphLegend />
          <StageHint run={run} />
          {!shownGraph && (graph.isLoading || !runId) ? (
            <LoadingState label="Chargement du graphe…" rows={1} className="h-[600px]" />
          ) : graph.error && !shownGraph ? (
            <ErrorState
              title="Impossible de charger le graphe"
              error={graph.error}
              onRetry={() => graph.refetch()}
            />
          ) : !shownGraph || shownGraph.nodes.length === 0 ? (
            <EmptyState
              className="h-[600px]"
              title="Aucun magasin"
              description="L’exécution n’a pas encore produit de signaux."
            />
          ) : (
            <>
              <FlowGraphView
                graph={shownGraph}
                className="h-[640px] 2xl:h-[700px]"
                onEdgeClick={onEdgeClick}
                onNodeClick={onNodeClick}
                onPaneClick={closePopover}
                selectedActionId={panelOpen ? panelActionId : null}
                selectedNodeId={selectedNodeId}
                renderNodePopover={renderNodePopover}
                fitKey={`${filters.state ?? 'all'}|${filters.deptId ?? 'all'}`}
              />
              {shownGraph.edges.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Aucun flux proposé{filterLabel ? ` pour ${filterLabel}` : ''} pour l’instant.
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <DecisionInspector
        actionId={panelOpen ? panelActionId : null}
        onClose={() => setPanelOpen(false)}
        variant="sheet"
      />
    </>
  );
}

function emptyTitleFor(run: Run): string {
  if (run.status === 'forecasting' || run.status === 'state_planning')
    return 'Les agents travaillent';
  return 'Aucune décision';
}

function emptyDescriptionFor(run: Run): string {
  switch (run.status) {
    case 'forecasting':
      return 'La chaîne de prévision calcule les besoins et les excédents.';
    case 'state_planning':
      return 'Les agents d’État préparent leurs propositions de transferts.';
    default:
      return 'Aucune action pour ce filtre.';
  }
}

/** One line telling the logistician what to do at this step. */
function StageHint({ run }: { run: Run }) {
  const pendingOf = (kind: 'transfer' | 'order') =>
    run.actions.filter((a) => a.kind === kind && a.status === 'pending').length;
  let icon = <InfoIcon className="size-4 shrink-0" />;
  let text: string;
  let tone = 'bg-muted text-muted-foreground';
  switch (run.status) {
    case 'forecasting':
      icon = <BotIcon className="size-4 shrink-0 animate-pulse" />;
      text = 'Prévision en cours (Timestral + backtest)…';
      break;
    case 'state_planning':
      icon = <BotIcon className="size-4 shrink-0 animate-pulse" />;
      text = 'Les 3 agents d’État lisent leurs signaux et proposent des transferts…';
      break;
    case 'awaiting_state_approval':
      icon = <MousePointerClickIcon className="size-4 shrink-0" />;
      text = `${pendingOf('transfer')} transfert(s) à valider (arrêt humain n° 1). Cliquez sur un flux pour approuver, modifier ou refuser.`;
      tone = 'bg-primary/10 text-primary';
      break;
    case 'supervising':
      icon = <BotIcon className="size-4 shrink-0 animate-pulse" />;
      text =
        'Le superviseur lit les rapports d’État et les transferts décidés, et prépare les commandes fournisseur…';
      break;
    case 'awaiting_supervisor_approval':
      icon = <MousePointerClickIcon className="size-4 shrink-0" />;
      text = `${pendingOf('order')} commande(s) fournisseur à valider (arrêt humain n° 2). La nourriture n’est jamais transférée.`;
      tone = 'bg-primary/10 text-primary';
      break;
    case 'done':
      icon = <CircleCheckIcon className="size-4 shrink-0" />;
      text =
        'Exécution terminée : les actions approuvées sont exécutées dans le bac à sable, rien de réel n’est parti.';
      tone = 'bg-reliable/10 text-reliable';
      break;
    case 'failed':
      icon = <TriangleAlertIcon className="size-4 shrink-0" />;
      text = run.error
        ? `L’exécution a échoué côté serveur : ${run.error}`
        : 'L’exécution a échoué côté serveur. Relancez une exécution ou consultez la trace.';
      tone = 'bg-unreliable/10 text-unreliable';
      break;
  }
  return (
    <p className={cn('flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium', tone)}>
      {icon}
      {text}
    </p>
  );
}
