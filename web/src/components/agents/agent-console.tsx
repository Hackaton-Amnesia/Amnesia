'use client';

import {
  ActivityIcon,
  BotIcon,
  CalendarIcon,
  ChartGanttIcon,
  DatabaseIcon,
  HandIcon,
  ListIcon,
  MessageSquareTextIcon,
  NetworkIcon,
  PlayIcon,
  ScanEyeIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { useRunContext } from '@/components/providers/run-context';
import { StatusBadge } from '@/components/shared/badges';
import { AgentInstructionsPanel } from '@/components/steering';
import { LangfuseExplorer } from '@/components/langfuse';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { AgentTimeline, CostSummary, type RunningStep } from '@/components/timeline/agent-timeline';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAgentCalls, useCreateRun, useTraceGraph } from '@/hooks/queries';
import type { Run } from '@/lib/types';

import { AgentCallsTable } from './agent-calls-table';
import { TraceGraphView } from './trace-graph';

const DEFAULT_AS_OF = '2016-04-24';

export function AgentConsole() {
  const { runId, run, isLoading, error, setRunId } = useRunContext();

  return (
    <div className="flex flex-col gap-4 md:gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Console des agents</h1>
        <p className="text-sm text-muted-foreground">
          Qui a fait quoi, combien de temps, pour combien : chaque appel est tracé dans Langfuse.
        </p>
      </div>

      <RunLauncher runId={runId} run={run} onRun={setRunId} />

      {error && !run ? (
        <ErrorState title="Impossible de charger l’exécution" error={error} />
      ) : isLoading && !run ? (
        <LoadingState label="Chargement de l’exécution…" rows={4} />
      ) : !run || !runId ? (
        <EmptyState
          icon={BotIcon}
          title="Aucune exécution"
          description="Lancez une exécution pour voir la chaîne de prévision, les agents d’État et le superviseur au travail."
        />
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
            <CostSummary run={run} />
            <ArchitectureCard />
          </div>
          <RunTabs runId={runId} run={run} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function RunLauncher({
  runId,
  run,
  onRun,
}: {
  runId: string | null;
  run: Run | undefined;
  onRun: (id: string) => void;
}) {
  const createRun = useCreateRun();
  const [asOf, setAsOf] = useState<string>('');
  const [openId, setOpenId] = useState('');
  const effectiveAsOf = asOf || run?.as_of || DEFAULT_AS_OF;

  const launch = () =>
    createRun.mutate(
      { as_of: effectiveAsOf },
      {
        onSuccess: ({ run_id }) => {
          toast.success('Exécution lancée', { description: `${run_id} · as_of ${effectiveAsOf}` });
          onRun(run_id);
        },
        onError: (e) =>
          toast.error('Lancement impossible', {
            description: e instanceof Error ? e.message : undefined,
          }),
      },
    );

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Exécution courante</span>
          {runId ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-medium">{runId}</span>
              {run && <StatusBadge status={run.status} />}
              {run && (
                <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                  <CalendarIcon className="size-3.5" />
                  as_of {run.as_of}
                </span>
              )}
            </div>
          ) : (
            <span className="text-sm text-muted-foreground">aucune</span>
          )}
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const id = openId.trim();
              if (id) onRun(id);
            }}
          >
            <div className="flex flex-col gap-1">
              <Label htmlFor="open-run" className="text-xs text-muted-foreground">
                Ouvrir une exécution
              </Label>
              <Input
                id="open-run"
                placeholder="run_id"
                value={openId}
                onChange={(e) => setOpenId(e.target.value)}
                className="h-8 w-40 font-mono text-xs"
              />
            </div>
            <Button type="submit" variant="outline" size="sm" disabled={!openId.trim()}>
              Ouvrir
            </Button>
          </form>

          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              launch();
            }}
          >
            <div className="flex flex-col gap-1">
              <Label htmlFor="as-of" className="text-xs text-muted-foreground">
                Date de référence (as_of)
              </Label>
              <Input
                id="as-of"
                type="date"
                value={effectiveAsOf}
                onChange={(e) => setAsOf(e.target.value)}
                className="h-8 w-40"
              />
            </div>
            <Button type="submit" size="sm" disabled={createRun.isPending || !effectiveAsOf}>
              <PlayIcon />
              {createRun.isPending ? 'Lancement…' : 'Lancer une exécution'}
            </Button>
          </form>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------

function RunTabs({ runId, run }: { runId: string; run: Run }) {
  const calls = useAgentCalls(runId);
  const running = useMemo<RunningStep[]>(
    () =>
      (calls.data ?? [])
        .filter((c) => c.status === 'running')
        .map((c) => ({
          agent: c.agent,
          step: c.step,
          started_at: c.started_at,
          duration_ms: c.duration_ms,
        })),
    [calls.data],
  );

  return (
    <Tabs defaultValue="langfuse">
      <TabsList>
        <TabsTrigger value="langfuse">
          <ActivityIcon />
          Traces Langfuse (réelles)
        </TabsTrigger>
        <TabsTrigger value="frise">
          <ChartGanttIcon />
          Frise de l’exécution
        </TabsTrigger>
        <TabsTrigger value="graphe">
          <NetworkIcon />
          Graphe de la trace
        </TabsTrigger>
        <TabsTrigger value="appels">
          <ListIcon />
          Appels
        </TabsTrigger>
        <TabsTrigger value="consignes">
          <MessageSquareTextIcon />
          Consignes
        </TabsTrigger>
      </TabsList>

      <TabsContent value="langfuse">
        <LangfuseExplorer runId={runId} />
      </TabsContent>

      <TabsContent value="frise">
        <Card>
          <CardHeader>
            <CardTitle>Frise de l’exécution</CardTitle>
            <CardDescription>
              Une ligne par étape. Les arrêts humains (validation des transferts) sont compressés.
              Survolez une barre pour le détail.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AgentTimeline steps={run.timeline} running={running} />
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="graphe">
        <Card>
          <CardHeader>
            <CardTitle>Graphe de la trace Langfuse</CardTitle>
            <CardDescription>
              Arbre des observations : étapes, générations LLM, appels d’outils. Cliquez un nœud
              pour son détail.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <TraceGraphPanel runId={runId} />
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="appels">
        <Card>
          <CardHeader>
            <CardTitle>Appels d’agents</CardTitle>
            <CardDescription>
              Relancez un agent avec un autre modèle : mistral-small-latest pour itérer,
              mistral-large-4 pour la démo.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AgentCallsTable runId={runId} />
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="consignes" className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Consignes permanentes</CardTitle>
            <CardDescription>
              Ce que chaque agent doit toujours respecter, en français. La consigne est ajoutée à
              son prompt système dès la prochaine exécution ; pour corriger une décision précise,
              écrivez plutôt à l’agent depuis la décision.
            </CardDescription>
          </CardHeader>
        </Card>
        <AgentInstructionsPanel />
      </TabsContent>
    </Tabs>
  );
}

function TraceGraphPanel({ runId }: { runId: string }) {
  const trace = useTraceGraph(runId);
  if (trace.isLoading) return <LoadingState label="Chargement de la trace Langfuse…" />;
  if (trace.error)
    return (
      <ErrorState
        title="Impossible de charger la trace"
        error={trace.error}
        onRetry={() => trace.refetch()}
      />
    );
  if (!trace.data) return <EmptyState title="Pas encore de trace" />;
  return <TraceGraphView graph={trace.data} />;
}

// ---------------------------------------------------------------------------

const ARCHI: { icon: typeof BotIcon; title: string; text: string }[] = [
  {
    icon: DatabaseIcon,
    title: 'Chaîne de prévision (du code)',
    text: 'Requête SQL sur ClickHouse, prévisions Timestral à 28 jours et 13 semaines avec quantiles, backtest et signaux. Pas de LLM.',
  },
  {
    icon: BotIcon,
    title: '3 agents d’État en parallèle',
    text: 'Californie, Texas, Wisconsin : chacun lit ses signaux et propose des transferts entre ses magasins, jamais d’aliments.',
  },
  {
    icon: ShieldCheckIcon,
    title: 'Un superviseur',
    text: 'Arbitre ce que les États n’ont pas pu régler et propose les commandes fournisseur.',
  },
  {
    icon: HandIcon,
    title: '2 arrêts humains',
    text: 'Le responsable valide les transferts, puis les commandes. Rien ne part : tout reste dans un bac à sable.',
  },
  {
    icon: ScanEyeIcon,
    title: 'Tout est tracé dans Langfuse',
    text: 'Chaque agent, chaque requête, chaque centime : latence, tokens et coût par appel.',
  },
];

function ArchitectureCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Comment ça marche</CardTitle>
        <CardDescription>Le plan multi-agents d’une exécution.</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="grid gap-3 sm:grid-cols-2">
          {ARCHI.map((a, i) => (
            <li key={a.title} className="flex gap-2.5">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <a.icon className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium">
                  {i + 1}. {a.title}
                </div>
                <p className="text-xs text-muted-foreground">{a.text}</p>
              </div>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
