'use client';

// Agent calls of a run (GET /runs/{id}/agents) with a « Relancer » row action that re-runs an
// LLM agent with a chosen model (POST /runs/{id}/agents/{agent}/rerun).

import { CheckIcon, ExternalLinkIcon, LoaderCircleIcon, RotateCwIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { DataTable, dataTableColumnHelper } from '@/components/shared/data-table';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAgentCalls, useRerunAgent } from '@/hooks/queries';
import { isNotAvailableError, RERUN_AVAILABLE, RERUN_UNAVAILABLE_MESSAGE } from '@/lib/api';
import { AGENT_MODELS } from '@/lib/constants';
import type { AgentCall, AgentCallStatus, AgentModel } from '@/lib/types';
import { cn } from '@/lib/utils';

import { agentLabel, formatCost, formatDuration, formatTokens, isRerunnable } from './format';

const STATUS_LABELS: Record<AgentCallStatus, string> = {
  queued: 'En attente',
  running: 'En cours',
  done: 'Terminé',
  error: 'Erreur',
};

const STATUS_CLASSES: Record<AgentCallStatus, string> = {
  queued: 'border-border bg-muted text-muted-foreground',
  running: 'border-primary/30 bg-primary/10 text-primary',
  done: 'border-reliable/30 bg-reliable/10 text-reliable',
  error: 'border-unreliable/30 bg-unreliable/10 text-unreliable',
};

export function AgentCallStatusBadge({ status }: { status: AgentCallStatus }) {
  return (
    <Badge variant="outline" className={STATUS_CLASSES[status]}>
      {status === 'running' && <LoaderCircleIcon className="animate-spin" />}
      {status === 'done' && <CheckIcon />}
      {STATUS_LABELS[status]}
    </Badge>
  );
}

const MODEL_INFO: Record<AgentModel, { title: string; hint: string }> = {
  'mistral-small-latest': { title: 'mistral-small-latest', hint: 'dev, ~10× moins cher' },
  'mistral-large-4': { title: 'mistral-large-4', hint: 'démo' },
};

const col = dataTableColumnHelper<AgentCall>();

export function AgentCallsTable({
  runId,
  className,
}: {
  runId: string | null;
  className?: string;
}) {
  const calls = useAgentCalls(runId);
  const rerun = useRerunAgent(runId);
  const [target, setTarget] = useState<AgentCall | null>(null);
  const [model, setModel] = useState<AgentModel>('mistral-small-latest');
  // Real API: rerun is tried; a 404/405/501 (NotAvailableError) disables it for the session.
  const [rerunAvailable, setRerunAvailable] = useState(RERUN_AVAILABLE);

  // Toast when a re-run we launched finishes (running -> done/error).
  const pending = useRef(new Map<string, AgentModel>());
  useEffect(() => {
    if (!calls.data) return;
    for (const [agent, m] of pending.current) {
      const c = calls.data.find((x) => x.agent === agent);
      if (!c || c.status === 'running' || c.status === 'queued') continue;
      pending.current.delete(agent);
      if (c.status === 'done') {
        toast.success(`${agentLabel(agent)} relancé avec ${m}`, {
          description: `${formatDuration(c.duration_ms)}, ${formatCost(c.cost_usd)}. ${c.summary}`,
        });
      } else {
        toast.error(`Échec de la relance de ${agentLabel(agent)}`);
      }
    }
  }, [calls.data]);

  const openRerun = (c: AgentCall) => {
    setModel(
      (AGENT_MODELS as string[]).includes(c.model)
        ? (c.model as AgentModel)
        : 'mistral-small-latest',
    );
    setTarget(c);
  };

  const confirmRerun = () => {
    if (!target) return;
    const agent = target.agent;
    rerun.mutate(
      { agent, model },
      {
        onSuccess: () => {
          pending.current.set(agent, model);
          toast.info(`Relance de ${agentLabel(agent)} lancée`, {
            description: `Modèle : ${model}`,
          });
          setTarget(null);
        },
        onError: (e) => {
          if (isNotAvailableError(e)) {
            setRerunAvailable(false);
            setTarget(null);
          }
          toast.error('Relance impossible', {
            description: e instanceof Error ? e.message : undefined,
          });
        },
      },
    );
  };

  const columns = useMemo(
    () => [
      col.accessor('agent', {
        header: 'Agent',
        cell: (info) => (
          <span className="font-medium whitespace-nowrap">{agentLabel(info.getValue())}</span>
        ),
      }),
      col.accessor('step', {
        header: 'Étape',
        cell: (info) => (
          <span className="block max-w-[10rem] text-xs whitespace-normal text-muted-foreground">
            {info.getValue()}
          </span>
        ),
      }),
      col.accessor('status', {
        header: 'Statut',
        cell: (info) => <AgentCallStatusBadge status={info.getValue()} />,
      }),
      col.accessor('model', {
        header: 'Modèle',
        cell: (info) => (
          <span className="block max-w-[9rem] font-mono text-[11px] break-all">
            {info.getValue()}
          </span>
        ),
      }),
      col.accessor('duration_ms', {
        header: 'Durée',
        cell: (info) => (
          <span className="tabular-nums whitespace-nowrap">
            {info.row.original.status === 'queued' ? '—' : formatDuration(info.getValue())}
          </span>
        ),
      }),
      col.accessor((r) => r.tokens_in + r.tokens_out, {
        id: 'tokens',
        header: 'Jetons',
        cell: (info) => (
          <span className="tabular-nums whitespace-nowrap">
            {formatTokens(info.row.original.tokens_in, info.row.original.tokens_out)}
          </span>
        ),
      }),
      col.accessor('cost_usd', {
        header: 'Coût',
        cell: (info) => (
          <span className="tabular-nums whitespace-nowrap">{formatCost(info.getValue())}</span>
        ),
      }),
      col.accessor('summary', {
        header: 'Résumé',
        enableSorting: false,
        cell: (info) => (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="line-clamp-2 max-w-[14rem] text-xs whitespace-normal text-muted-foreground">
                {info.getValue()}
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-md">{info.getValue()}</TooltipContent>
          </Tooltip>
        ),
      }),
      col.display({
        id: 'actions',
        header: '',
        cell: (info) => {
          const c = info.row.original;
          const canRerun = rerunAvailable && isRerunnable(c.agent);
          const busy = c.status === 'running' || c.status === 'queued';
          return (
            <div className="flex items-center justify-end gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button asChild variant="ghost" size="icon" className="size-7">
                    <a href={c.langfuse_observation_url} target="_blank" rel="noopener noreferrer">
                      <ExternalLinkIcon />
                      <span className="sr-only">Voir dans Langfuse</span>
                    </a>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Voir dans Langfuse</TooltipContent>
              </Tooltip>
              {canRerun ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2"
                  disabled={busy}
                  onClick={() => openRerun(c)}
                >
                  <RotateCwIcon className={cn(c.status === 'running' && 'animate-spin')} />
                  Relancer
                </Button>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span tabIndex={0}>
                      <Button variant="outline" size="sm" className="h-7 px-2" disabled>
                        <RotateCwIcon />
                        Relancer
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {!rerunAvailable
                      ? `${RERUN_UNAVAILABLE_MESSAGE}.`
                      : 'Chaîne de prévision : du code, pas un agent LLM.'}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          );
        },
      }),
    ],
    [rerunAvailable],
  );

  if (!runId) return <EmptyState className={className} title="Aucune exécution sélectionnée" />;
  if (calls.isLoading)
    return <LoadingState className={className} label="Chargement des appels d’agents…" />;
  if (calls.error)
    return (
      <ErrorState
        className={className}
        title="Impossible de charger les appels d’agents"
        error={calls.error}
        onRetry={() => calls.refetch()}
      />
    );

  return (
    <div className={className}>
      <DataTable
        data={calls.data ?? []}
        columns={columns}
        getRowId={(r) => `${r.agent}|${r.step}`}
        emptyLabel="Aucun appel d’agent pour cette exécution."
      />

      <Dialog open={!!target} onOpenChange={(o) => !o && !rerun.isPending && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Relancer {target ? agentLabel(target.agent) : ''}</DialogTitle>
            <DialogDescription>
              L’agent refait son travail sur les mêmes données. La nouvelle exécution est tracée
              dans Langfuse.
            </DialogDescription>
          </DialogHeader>
          <div role="radiogroup" aria-label="Modèle" className="grid gap-2 sm:grid-cols-2">
            {AGENT_MODELS.map((m) => {
              const active = model === m;
              return (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setModel(m)}
                  className={cn(
                    'flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-muted',
                  )}
                >
                  <span className="font-mono text-sm font-medium">{MODEL_INFO[m].title}</span>
                  <span className="text-xs text-muted-foreground">{MODEL_INFO[m].hint}</span>
                </button>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)} disabled={rerun.isPending}>
              Annuler
            </Button>
            <Button onClick={confirmRerun} disabled={rerun.isPending}>
              {rerun.isPending ? <LoaderCircleIcon className="animate-spin" /> : <RotateCwIcon />}
              Relancer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
