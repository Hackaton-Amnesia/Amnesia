'use client';

// « Langfuse (en direct) »: live view of the Langfuse Cloud data of a run (session = run_id).
// Session picker (default: the current run if Langfuse has it, else the latest real session),
// KPIs from the metrics API, then tree / timeline / costs / scores. Polls every 15 s while the
// tab is visible; the public API lags a few minutes, which the header says.

import { ExternalLinkIcon, FlaskConicalIcon, InfoIcon, RefreshCwIcon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { AgentBadge } from '@/components/decision-inspector/agent-badge';
import { LoadingState } from '@/components/shared/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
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
import { LangfuseScoreChips, LangfuseScores } from './langfuse-scores';
import { LangfuseTimeline } from './langfuse-timeline';
import { LangfuseTraceTree } from './langfuse-trace-tree';
import {
  formatAge,
  formatClock,
  formatDuration,
  formatInt,
  formatLatency,
  formatLfCost,
  formatTokens,
} from './lf-format';
import {
  appAgentId,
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
  const agents = s.agents.length ? s.agents.join(', ') : s.rootNames.join(', ');
  return `${s.sessionId} · ${formatClock(s.firstTime)} · ${s.nObservations} obs.${agents ? ` · ${agents}` : ''}`;
}

export function LangfuseExplorer({ runId, className }: { runId?: string | null; className?: string }) {
  const project = useLangfuseProject();
  const sessionsQ = useLangfuseSessions();
  const refresh = useLangfuseRefresh();
  const now = useNow(5000);

  const [picked, setPicked] = useState<string | null>(null);
  const [showTests, setShowTests] = useState(false);
  const [dimension, setDimension] = useState<LfMetricsDimension>('name');

  const sessions = useMemo(() => (sessionsQ.data?.sessions ?? []).filter((s) => s.sessionId), [sessionsQ.data]);
  const noSessionCount = sessionsQ.data?.sessions.find((s) => !s.sessionId)?.nObservations ?? 0;
  const runInLangfuse = Boolean(runId && sessions.some((s) => s.sessionId === runId));
  const defaultSession = runInLangfuse
    ? (runId as string)
    : (sessions.find((s) => s.kind === 'run')?.sessionId ?? sessions[0]?.sessionId ?? null);
  const sessionId = picked ?? defaultSession;
  const session = sessions.find((s) => s.sessionId === sessionId) ?? null;
  const visibleSessions = sessions.filter((s) => showTests || s.kind === 'run' || s.sessionId === sessionId);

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
        ? (traceId: string, observationId?: string | null) => traceUrl(baseUrl, projectId, traceId, observationId ?? undefined)
        : undefined,
    [projectId, baseUrl],
  );

  const kpis = useMemo(() => {
    const agentNames = [...new Set(observations.filter((o) => o.type === 'AGENT').map((o) => o.name))];
    let t0 = Infinity;
    let t1 = -Infinity;
    for (const o of observations) {
      t0 = Math.min(t0, new Date(o.startTime).getTime());
      t1 = Math.max(t1, new Date(o.endTime ?? o.startTime).getTime());
    }
    const totals = metricsName.data?.totals;
    const genRow = metricsType.data?.rows.find((r) => r.key === 'GENERATION');
    const p95ByAgent = agentNames
      .map((a) => ({ agent: a, p95: metricsName.data?.rows.find((r) => r.key === a)?.p95LatencyMs ?? null }))
      .sort((a, b) => a.agent.localeCompare(b.agent));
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
      p95ByAgent,
    };
  }, [observations, metricsName.data, metricsType.data, obsQ.data]);

  const queries = [sessionsQ, obsQ, scoresQ, metricsName, metricsType];
  const lastUpdate = Math.max(0, ...queries.map((q) => q.dataUpdatedAt));
  const fetching = queries.some((q) => q.isFetching);
  const refreshFailed = queries.some((q) => q.isError && q.data !== undefined);
  const stale = refreshFailed || (lastUpdate > 0 && now - lastUpdate > LANGFUSE_POLL_MS * 4);

  // ---- Global states ----
  if (sessionsQ.isPending) return <LoadingState className={className} label="Lecture des sessions Langfuse…" />;
  if (sessionsQ.isError && !sessionsQ.data) {
    return <LangfuseQueryError className={className} error={sessionsQ.error} onRetry={() => sessionsQ.refetch()} />;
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
      {/* Header */}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={sessionId ?? undefined} onValueChange={setPicked}>
          <SelectTrigger className="max-w-[460px] min-w-[260px]" aria-label="Session Langfuse">
            <SelectValue placeholder="Choisir une session" />
          </SelectTrigger>
          <SelectContent>
            {visibleSessions.map((s) => (
              <SelectItem key={s.sessionId} value={s.sessionId}>
                <span className="truncate font-mono text-xs">{sessionLabel(s)}</span>
                {s.kind === 'test' && (
                  <Badge variant="outline" className="ml-1 text-[10px]">
                    test
                  </Badge>
                )}
                {s.sessionId === runId && (
                  <Badge variant="secondary" className="ml-1 text-[10px]">
                    exécution courante
                  </Badge>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1.5">
          <Checkbox id="lf-show-tests" checked={showTests} onCheckedChange={(v) => setShowTests(v === true)} />
          <Label htmlFor="lf-show-tests" className="text-xs font-normal text-muted-foreground">
            Sessions de test ({sessions.filter((s) => s.kind === 'test').length})
          </Label>
        </div>
        {session?.kind === 'test' && (
          <Badge variant="outline" className="gap-1 border-amber-400 text-amber-700 dark:text-amber-300">
            <FlaskConicalIcon className="size-3" />
            Session de test
          </Badge>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span className={cn('text-xs tabular-nums', stale ? 'text-amber-600' : 'text-muted-foreground')}>
            Dernière mise à jour {lastUpdate ? `${formatClock(new Date(lastUpdate).toISOString())} (${formatAge(lastUpdate, now)})` : '—'}
          </span>
          <Button variant="outline" size="sm" onClick={() => refresh()} disabled={fetching}>
            <RefreshCwIcon className={cn(fetching && 'animate-spin')} />
            Actualiser
          </Button>
          {(session?.url ?? obsQ.data?.sessionUrl) && (
            <Button asChild size="sm">
              <a href={(session?.url ?? obsQ.data?.sessionUrl) as string} target="_blank" rel="noopener noreferrer">
                <ExternalLinkIcon />
                Ouvrir dans Langfuse
              </a>
            </Button>
          )}
        </div>
      </div>

      {/* Notices */}
      <div className="flex flex-col gap-1.5 text-xs">
        <p className="flex items-center gap-1.5 text-muted-foreground">
          <InfoIcon className="size-3.5 shrink-0" />
          Données lues en direct depuis l’API publique Langfuse Cloud : elles peuvent avoir quelques minutes de retard.
          Actualisation automatique toutes les 15 s tant que l’onglet est ouvert.
        </p>
        {runId && !runInLangfuse && (
          <p className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
            <TriangleAlertIcon className="size-3.5 shrink-0" />
            L’exécution <span className="font-mono">{runId}</span> n’est pas (encore) dans Langfuse
            {sessionId ? <> : affichage de la session <span className="font-mono">{sessionId}</span>.</> : '.'}
          </p>
        )}
        {stale && (
          <p className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
            <TriangleAlertIcon className="size-3.5 shrink-0" />
            Données possiblement périmées : la dernière actualisation {refreshFailed ? 'a échoué' : 'date de plus d’une minute'}.
          </p>
        )}
        {(obsQ.data?.truncated || sessionsQ.data?.truncated) && (
          <p className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
            <TriangleAlertIcon className="size-3.5 shrink-0" />
            Résultat tronqué (plus de 20 000 observations) : ouvrez Langfuse pour la liste complète.
          </p>
        )}
      </div>

      {obsQ.isPending ? (
        <LoadingState label="Lecture des observations Langfuse…" />
      ) : obsQ.isError && !obsQ.data ? (
        <LangfuseQueryError error={obsQ.error} onRetry={() => obsQ.refetch()} />
      ) : !observations.length ? (
        <LangfuseEmpty />
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Kpi
              label="Coût total"
              value={formatLfCost(kpis.cost)}
              hint={kpis.cost === 0 && kpis.tin + kpis.tout > 0 ? 'modèle non tarifé dans Langfuse' : undefined}
            />
            <Kpi label="Tokens (entrée → sortie)" value={formatTokens(kpis.tin, kpis.tout)} />
            <Kpi label="Appels Mistral" value={formatInt(kpis.generations)} hint="générations LLM" />
            <Kpi label="Appels d’outils" value={formatInt(kpis.tools)} hint="tool.* et action.*" />
            <Kpi label="Durée" value={formatDuration(kpis.duration)} hint={`${kpis.traces} trace${kpis.traces > 1 ? 's' : ''}`} />
            <Kpi
              label="Observations"
              value={formatInt(observations.length)}
              hint={kpis.errors ? `${kpis.errors} en erreur` : 'aucune erreur'}
              warn={kpis.errors > 0}
            />
          </div>

          {kpis.p95ByAgent.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Latence p95 par agent</span>
              {kpis.p95ByAgent.map(({ agent, p95 }) => (
                <span key={agent} className="inline-flex items-center gap-1.5">
                  <AgentBadge agent={appAgentId(agent) ?? agent} />
                  <span className="text-xs font-medium tabular-nums">{formatLatency(p95)}</span>
                </span>
              ))}
            </div>
          )}

          {scoresQ.data && scoresQ.data.scores.length > 0 && <LangfuseScoreChips scores={scoresQ.data.scores} />}

          <Tabs defaultValue="tree">
            <TabsList>
              <TabsTrigger value="tree">Arbre</TabsTrigger>
              <TabsTrigger value="timeline">Frise</TabsTrigger>
              <TabsTrigger value="costs">Coûts &amp; latences</TabsTrigger>
              <TabsTrigger value="scores">
                Scores{scoresQ.data ? ` (${scoresQ.data.scores.length})` : ''}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="tree">
              <LangfuseTraceTree observations={observations} traceUrlFor={traceUrlFor} />
            </TabsContent>
            <TabsContent value="timeline">
              <LangfuseTimeline observations={observations} />
            </TabsContent>
            <TabsContent value="costs">
              <Card>
                <CardContent className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">Regrouper par</span>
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
                    <LangfuseQueryError error={metricsChart.error} onRetry={() => metricsChart.refetch()} />
                  ) : metricsChart.data ? (
                    <LangfuseCostChart metrics={metricsChart.data} agents={kpis.agentNames} />
                  ) : null}
                </CardContent>
              </Card>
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

function Kpi({ label, value, hint, warn }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div className="rounded-lg border bg-muted/30 px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      {hint && <div className={cn('text-[11px]', warn ? 'text-red-600' : 'text-muted-foreground')}>{hint}</div>}
    </div>
  );
}
