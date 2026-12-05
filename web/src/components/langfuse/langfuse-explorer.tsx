'use client';

// « Langfuse (en direct) »: live view of the Langfuse Cloud data of a run (session = run_id).
// Session picker (default: the current run if Langfuse has it, else the latest real session),
// KPIs from the metrics API, then tree / timeline / costs / scores. Polls every 60 s while the
// tab is visible; the public API lags a few minutes, which the header says.

import { useEffect, useMemo, useState } from 'react';

import { LoadingState } from '@/components/shared/states';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

import {
  LANGFUSE_POLL_MS,
  useLangfuseMetrics,
  useLangfuseObservations,
  useLangfuseProject,
  useLangfuseRefresh,
  useLangfuseScores,
  useLangfuseSessions,
} from './hooks';
import { LangfuseCostChart } from './langfuse-cost-chart';
import { LangfuseScores } from './langfuse-scores';
import { LangfuseTimeline } from './langfuse-timeline';
import { LangfuseOutline } from './langfuse-outline';
import { LangfuseTraceTree } from './langfuse-trace-tree';
import {
  formatAge,
  formatClock,
  formatDuration,
  formatInt,
  formatLfCost,
  formatTokens,
} from './lf-format';
import {
  isGeneration,
  isToolObservation,
  traceUrl,
  type LfMetricsDimension,
  type LfSession,
} from './model';
import { LangfuseEmpty, LangfuseQueryError } from './shared';

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function sessionLabel(s: LfSession): string {
  return `${s.sessionId}, ${formatClock(s.firstTime)}, ${s.nObservations} observations`;
}

export function LangfuseExplorer({
  runId,
  className,
}: {
  runId?: string | null;
  className?: string;
}) {
  const project = useLangfuseProject();
  const sessionsQ = useLangfuseSessions();
  const refresh = useLangfuseRefresh();
  const now = useNow(5000);

  const [picked, setPicked] = useState<string | null>(null);
  const [showTests, setShowTests] = useState(false);
  const [dimension, setDimension] = useState<LfMetricsDimension>('name');

  const sessions = useMemo(
    () => (sessionsQ.data?.sessions ?? []).filter((s) => s.sessionId),
    [sessionsQ.data],
  );
  const noSessionCount = sessionsQ.data?.sessions.find((s) => !s.sessionId)?.nObservations ?? 0;
  const runInLangfuse = Boolean(runId && sessions.some((s) => s.sessionId === runId));
  const defaultSession = runInLangfuse
    ? (runId as string)
    : (sessions.find((s) => s.kind === 'run')?.sessionId ?? sessions[0]?.sessionId ?? null);
  const sessionId = picked ?? defaultSession;
  const session = sessions.find((s) => s.sessionId === sessionId) ?? null;
  const visibleSessions = sessions.filter(
    (s) => showTests || s.kind === 'run' || s.sessionId === sessionId,
  );

  const obsQ = useLangfuseObservations(sessionId);
  const scoresQ = useLangfuseScores(sessionId);
  const metricsName = useLangfuseMetrics(sessionId, 'name');
  const metricsType = useLangfuseMetrics(sessionId, 'type');
  const metricsChart = useLangfuseMetrics(sessionId, dimension);

  const observations = useMemo(() => obsQ.data?.observations ?? [], [obsQ.data]);
  const projectId = project.data?.projectId ?? obsQ.data?.projectId ?? null;
  const baseUrl = project.data?.baseUrl ?? null;
  const traceUrlFor = useMemo(
    () =>
      projectId && baseUrl
        ? (traceId: string, observationId?: string | null) =>
            traceUrl(baseUrl, projectId, traceId, observationId ?? undefined)
        : undefined,
    [projectId, baseUrl],
  );

  const kpis = useMemo(() => {
    const agentNames = [
      ...new Set(observations.filter((o) => o.type === 'AGENT').map((o) => o.name)),
    ];
    let t0 = Infinity;
    let t1 = -Infinity;
    for (const o of observations) {
      t0 = Math.min(t0, new Date(o.startTime).getTime());
      t1 = Math.max(t1, new Date(o.endTime ?? o.startTime).getTime());
    }
    const totals = metricsName.data?.totals;
    const genRow = metricsType.data?.rows.find((r) => r.key === 'GENERATION');
    return {
      agentNames,
      cost: totals?.totalCost ?? observations.reduce((a, o) => a + (o.totalCost ?? 0), 0),
      tin: totals?.inputTokens ?? observations.reduce((a, o) => a + o.inputTokens, 0),
      tout: totals?.outputTokens ?? observations.reduce((a, o) => a + o.outputTokens, 0),
      generations: genRow?.count ?? observations.filter(isGeneration).length,
      tools: observations.filter(isToolObservation).length,
      duration: Number.isFinite(t0) && Number.isFinite(t1) ? t1 - t0 : 0,
      traces: obsQ.data?.traceIds.length ?? 0,
      errors: observations.filter((o) => o.level === 'ERROR').length,
    };
  }, [observations, metricsName.data, metricsType.data, obsQ.data]);

  const queries = [sessionsQ, obsQ, scoresQ, metricsName, metricsType];
  const lastUpdate = Math.max(0, ...queries.map((q) => q.dataUpdatedAt));
  const fetching = queries.some((q) => q.isFetching);
  const refreshFailed = queries.some((q) => q.isError && q.data !== undefined);
  const stale = refreshFailed || (lastUpdate > 0 && now - lastUpdate > LANGFUSE_POLL_MS * 4);

  // ---- Global states ----
  if (sessionsQ.isPending)
    return <LoadingState className={className} label="Lecture des sessions Langfuse…" />;
  if (sessionsQ.isError && !sessionsQ.data) {
    return (
      <LangfuseQueryError
        className={className}
        error={sessionsQ.error}
        onRetry={() => sessionsQ.refetch()}
      />
    );
  }
  if (!sessions.length) {
    return (
      <LangfuseEmpty
        className={className}
        description={`Aucune session Langfuse sur les 14 derniers jours${noSessionCount ? ` (${noSessionCount} observations sans session ignorées)` : ''}. Les traces arrivent avec quelques minutes de retard.`}
      />
    );
  }

  return (
    <div className={cn('flex flex-col gap-4', className)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Select value={sessionId ?? undefined} onValueChange={setPicked}>
          <SelectTrigger className="h-8 max-w-[420px] min-w-[240px]" aria-label="Session Langfuse">
            <SelectValue placeholder="Choisir une session" />
          </SelectTrigger>
          <SelectContent>
            {visibleSessions.map((s) => (
              <SelectItem key={s.sessionId} value={s.sessionId}>
                <span className="truncate font-mono text-xs">{sessionLabel(s)}</span>
                {s.sessionId === runId ? (
                  <span className="ml-1 text-xs text-muted-foreground">(exécution courante)</span>
                ) : s.kind === 'test' ? (
                  <span className="ml-1 text-xs text-muted-foreground">(test)</span>
                ) : null}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1.5">
          <Checkbox
            id="lf-show-tests"
            checked={showTests}
            onCheckedChange={(v) => setShowTests(v === true)}
          />
          <Label htmlFor="lf-show-tests" className="text-xs font-normal text-muted-foreground">
            Afficher les sessions de test ({sessions.filter((s) => s.kind === 'test').length})
          </Label>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span
            className={cn(
              'text-xs tabular-nums',
              stale ? 'text-destructive' : 'text-muted-foreground',
            )}
            title="Lu depuis l’API publique Langfuse, actualisé toutes les 60 s ; quelques minutes de retard possibles."
          >
            Mis à jour {lastUpdate ? formatAge(lastUpdate, now) : '—'}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2"
            onClick={() => refresh()}
            disabled={fetching}
          >
            {fetching ? 'Actualisation…' : 'Actualiser'}
          </Button>
          {(session?.url ?? obsQ.data?.sessionUrl) && (
            <a
              href={(session?.url ?? obsQ.data?.sessionUrl) as string}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline underline-offset-4 hover:text-signal focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              Ouvrir dans Langfuse
            </a>
          )}
        </div>
      </div>

      {(session?.kind === 'test' ||
        (runId && !runInLangfuse) ||
        stale ||
        obsQ.data?.truncated ||
        sessionsQ.data?.truncated) && (
        <div className="flex flex-col gap-1 text-sm">
          {session?.kind === 'test' && (
            <p className="text-muted-foreground">Session de test, pas une exécution réelle.</p>
          )}
          {runId && !runInLangfuse && (
            <p className="text-muted-foreground">
              L’exécution <span className="font-mono">{runId}</span> n’est pas encore dans Langfuse
              {sessionId ? (
                <>
                  {' '}
                  ; affichage de <span className="font-mono">{sessionId}</span>.
                </>
              ) : (
                '.'
              )}
            </p>
          )}
          {stale && (
            <p className="text-destructive">
              Données peut-être périmées : la dernière actualisation{' '}
              {refreshFailed ? 'a échoué' : 'date de plus d’une minute'}.
            </p>
          )}
          {(obsQ.data?.truncated || sessionsQ.data?.truncated) && (
            <p className="text-muted-foreground">
              Résultat tronqué à 20 000 observations : la liste complète est dans Langfuse.
            </p>
          )}
        </div>
      )}

      {obsQ.isPending ? (
        <LoadingState label="Lecture des observations Langfuse…" />
      ) : obsQ.isError && !obsQ.data ? (
        <LangfuseQueryError error={obsQ.error} onRetry={() => obsQ.refetch()} />
      ) : !observations.length ? (
        <LangfuseEmpty />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-x-10 gap-y-4 border-b pb-5 sm:flex sm:flex-wrap">
            <Figure
              label="Coût"
              value={formatLfCost(kpis.cost)}
              note={kpis.cost === 0 && kpis.tin + kpis.tout > 0 ? 'modèle non tarifé' : undefined}
              lead
            />
            <Figure label="Jetons entrée / sortie" value={formatTokens(kpis.tin, kpis.tout)} />
            <Figure label="Appels Mistral" value={formatInt(kpis.generations)} />
            <Figure
              label="Durée"
              value={formatDuration(kpis.duration)}
              note={
                kpis.errors
                  ? `${kpis.errors} observation${kpis.errors > 1 ? 's' : ''} en erreur`
                  : undefined
              }
              warn={kpis.errors > 0}
            />
          </dl>

          <Tabs defaultValue="outline">
            <TabsList>
              <TabsTrigger value="outline">Étapes</TabsTrigger>
              <TabsTrigger value="tree">Arbre complet</TabsTrigger>
              <TabsTrigger value="timeline">Chronologie</TabsTrigger>
              <TabsTrigger value="costs">Coûts et latences</TabsTrigger>
              <TabsTrigger value="scores">
                Scores{scoresQ.data ? ` (${scoresQ.data.scores.length})` : ''}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="outline">
              <LangfuseOutline observations={observations} />
            </TabsContent>
            <TabsContent value="tree">
              <LangfuseTraceTree observations={observations} traceUrlFor={traceUrlFor} />
            </TabsContent>
            <TabsContent value="timeline">
              <LangfuseTimeline observations={observations} />
            </TabsContent>
            <TabsContent value="costs">
              <div className="flex flex-col gap-3 pt-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-muted-foreground">Regrouper par</span>
                  <ToggleGroup
                    type="single"
                    size="sm"
                    variant="outline"
                    value={dimension}
                    onValueChange={(v) => v && setDimension(v as LfMetricsDimension)}
                  >
                    <ToggleGroupItem value="name">Nom</ToggleGroupItem>
                    <ToggleGroupItem value="type">Type</ToggleGroupItem>
                    <ToggleGroupItem value="model">Modèle</ToggleGroupItem>
                  </ToggleGroup>
                </div>
                {metricsChart.isPending ? (
                  <LoadingState rows={2} label="Lecture des métriques Langfuse…" />
                ) : metricsChart.isError && !metricsChart.data ? (
                  <LangfuseQueryError
                    error={metricsChart.error}
                    onRetry={() => metricsChart.refetch()}
                  />
                ) : metricsChart.data ? (
                  <LangfuseCostChart metrics={metricsChart.data} agents={kpis.agentNames} />
                ) : null}
              </div>
            </TabsContent>
            <TabsContent value="scores">
              {scoresQ.isPending ? (
                <LoadingState rows={2} label="Lecture des scores Langfuse…" />
              ) : scoresQ.isError && !scoresQ.data ? (
                <LangfuseQueryError error={scoresQ.error} onRetry={() => scoresQ.refetch()} />
              ) : (
                <LangfuseScores scores={scoresQ.data?.scores ?? []} traceUrlFor={traceUrlFor} />
              )}
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}

function Figure({
  label,
  value,
  note,
  lead,
  warn,
}: {
  label: string;
  value: string;
  note?: string;
  lead?: boolean;
  warn?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('font-medium tabular-nums', lead ? 'text-3xl' : 'text-xl')}>{value}</dd>
      {note && (
        <dd className={cn('text-xs', warn ? 'text-destructive' : 'text-muted-foreground')}>
          {note}
        </dd>
      )}
    </div>
  );
}
