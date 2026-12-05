'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { useRunContext } from '@/components/providers/run-context';
import { AgentInstructionsPanel } from '@/components/steering';
import { LangfuseExplorer } from '@/components/langfuse';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { AgentTimeline, type RunningStep } from '@/components/timeline/agent-timeline';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAgentCalls, useCreateRun } from '@/hooks/queries';
import type { Run, RunStatus } from '@/lib/types';

import { AgentCallsTable } from './agent-calls-table';

const DEFAULT_AS_OF = '2016-04-24';

export function AgentConsole() {
  const { runId, run, isLoading, error, setRunId } = useRunContext();

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Agents</h1>
          <p className="text-sm text-muted-foreground">
            Ce que chaque agent a fait pendant l’exécution, tracé dans Langfuse.
          </p>
        </div>
        <RunLauncher runId={runId} run={run} onRun={setRunId} />
      </header>

      {error && !run ? (
        <ErrorState title="Impossible de charger l’exécution" error={error} />
      ) : isLoading && !run ? (
        <LoadingState label="Chargement de l’exécution…" rows={4} />
      ) : !run || !runId ? (
        <EmptyState
          title="Aucune exécution ouverte."
          description="Choisissez une date de référence et lancez une exécution."
        />
      ) : (
        <RunTabs runId={runId} run={run} />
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
          toast.success('Exécution lancée', { description: `${run_id}, au ${effectiveAsOf}` });
          onRun(run_id);
        },
        onError: (e) =>
          toast.error('Lancement impossible', {
            description: e instanceof Error ? e.message : undefined,
          }),
      },
    );

  return (
    <div className="flex flex-col gap-2 lg:items-end">
      <div className="flex flex-wrap items-end gap-2">
        <form
          className="flex items-end gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const id = openId.trim();
            if (id) onRun(id);
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="open-run" className="text-xs font-normal text-muted-foreground">
              Exécution
            </Label>
            <Input
              id="open-run"
              placeholder={runId ?? 'run_id'}
              value={openId}
              onChange={(e) => setOpenId(e.target.value)}
              className="h-8 w-44 font-mono text-xs"
            />
          </div>
          <Button type="submit" variant="ghost" size="sm" disabled={!openId.trim()}>
            Ouvrir
          </Button>
        </form>

        <form
          className="flex items-end gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            launch();
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="as-of" className="text-xs font-normal text-muted-foreground">
              Date de référence
            </Label>
            <Input
              id="as-of"
              type="date"
              value={effectiveAsOf}
              onChange={(e) => setAsOf(e.target.value)}
              className="h-8 w-36"
            />
          </div>
          <Button type="submit" size="sm" disabled={createRun.isPending || !effectiveAsOf}>
            {createRun.isPending ? 'Lancement…' : 'Lancer'}
          </Button>
        </form>
      </div>
      {runId && (
        <p className="text-xs text-muted-foreground">
          Ouverte : <span className="font-mono text-foreground">{runId}</span>
          {run && (
            <>
              , {RUN_STATUS[run.status]}, au {run.as_of}
            </>
          )}
        </p>
      )}
    </div>
  );
}

const RUN_STATUS: Record<RunStatus, string> = {
  forecasting: 'prévision en cours',
  state_planning: 'agents d’État au travail',
  awaiting_state_approval: 'transferts à valider',
  supervising: 'superviseur au travail',
  awaiting_supervisor_approval: 'commandes à valider',
  done: 'terminée',
  failed: 'en échec',
};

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
    <Tabs defaultValue="langfuse" className="gap-4">
      <TabsList>
        <TabsTrigger value="langfuse">Trace (Langfuse)</TabsTrigger>
        <TabsTrigger value="frise">Frise prévue</TabsTrigger>
        <TabsTrigger value="appels">Appels</TabsTrigger>
        <TabsTrigger value="consignes">Consignes</TabsTrigger>
      </TabsList>

      <TabsContent value="langfuse">
        <LangfuseExplorer runId={runId} />
      </TabsContent>

      <TabsContent value="frise" className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Une ligne par étape ; les validations humaines sont compressées.
        </p>
        <AgentTimeline steps={run.timeline} running={running} />
      </TabsContent>

      <TabsContent value="appels" className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Relancez un agent avec un autre modèle depuis sa ligne.
        </p>
        <AgentCallsTable runId={runId} />
      </TabsContent>

      <TabsContent value="consignes" className="flex flex-col gap-3">
        <p className="max-w-[68ch] text-sm text-muted-foreground">
          Ajoutées au prompt système de l’agent dès la prochaine exécution.
        </p>
        <AgentInstructionsPanel />
      </TabsContent>
    </Tabs>
  );
}
