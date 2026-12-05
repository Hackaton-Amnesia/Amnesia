'use client';

import { ArrowRightIcon, CheckIcon, FactoryIcon, Loader2Icon, TruckIcon, XIcon } from 'lucide-react';
import type { KeyboardEvent, MouseEvent } from 'react';

import { useRunContext } from '@/components/providers/run-context';
import { ActionStatusBadge, ReliabilityBadge } from '@/components/shared/badges';
import { formatQty } from '@/components/shared/qty-range';
import { EmptyState } from '@/components/shared/states';
import { StoreName, StoreText } from '@/components/shared/store-name';
import { Button } from '@/components/ui/button';
import { deptOfItem } from '@/lib/constants';
import type { Action, ActionKind, ActionStatus, Run, StateId } from '@/lib/types';
import { cn } from '@/lib/utils';

import { ACTION_KIND_LABELS, actionRoute, actionState, decidedQty, decisionBlocker, sortActions } from './decision-utils';
import { useDecide } from './use-decide';

export interface DecisionCardProps {
  action: Action;
  /** Run used to tell whether the action is decidable now (defaults to the current run). */
  run?: Run;
  /** Called with action_id when the card is clicked (e.g. open the DecisionPanel). */
  onSelect?: (actionId: string) => void;
  selected?: boolean;
  /** Shows small Approuver / Refuser buttons when the action can be decided now. */
  quickActions?: boolean;
  className?: string;
}

/** Card for lists: who moves what, the quantity with its uncertainty side by side, the agent's reason, the signed state. */
export function DecisionCard({
  action,
  run: runProp,
  onSelect,
  selected,
  quickActions,
  className,
}: DecisionCardProps) {
  const ctx = useRunContext();
  const run = runProp ?? ctx.run;
  const { decide, pendingActionId } = useDecide();
  const { from, to } = actionRoute(action);
  const blocker = decisionBlocker(action, run);
  const busy = pendingActionId === action.action_id;
  const Icon = action.kind === 'order' ? FactoryIcon : TruckIcon;

  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation();
    fn();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect?.(action.action_id);
    }
  };

  const signed = decidedQty(action);
  const decided = action.status !== 'pending';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect?.(action.action_id)}
      onKeyDown={onKey}
      className={cn(
        'flex cursor-pointer flex-col gap-3 rounded-lg border bg-card p-4 text-left transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        action.status === 'pending' && 'border-rule-2',
        action.status === 'rejected' && 'opacity-70',
        selected && 'ring-2 ring-primary',
        className,
      )}
    >
      {/* Qui bouge quoi : le trajet en noms de villes, le produit, puis l'état. */}
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 text-base leading-snug font-semibold">
            {action.kind === 'transfer' ? <StoreName id={from} variant="short" /> : <span>{from}</span>}
            <span className="sr-only">vers</span>
            <ArrowRightIcon className="size-4 shrink-0 self-center text-muted-foreground" aria-hidden />
            <StoreName id={to} variant="short" />
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {ACTION_KIND_LABELS[action.kind]} de{' '}
            <span className="font-mono text-foreground" translate="no">
              {action.payload.item_id}
            </span>
          </p>
        </div>
        <ActionStatusBadge status={action.status} className="shrink-0" />
      </div>

      {/* La quantité avec son incertitude, côte à côte : c'est ce que l'humain signe. */}
      <dl className="num grid grid-cols-[1fr_1fr_auto] items-end gap-x-4 border-y py-2.5">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Cas médian</dt>
          <dd className={cn('text-xl leading-tight font-semibold', signed !== null && 'text-muted-foreground')}>
            {formatQty(action.payload.qty_median)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Pour couvrir 9 cas sur 10</dt>
          <dd className={cn('text-xl leading-tight font-semibold', signed !== null && 'text-muted-foreground')}>
            {formatQty(action.payload.qty_q90)}
          </dd>
        </div>
        <ReliabilityBadge reliability={action.payload.reliability} className="mb-0.5" />
      </dl>

      {/* Pourquoi l'agent le propose. */}
      {action.payload.reason && (
        <p className="line-clamp-2 text-sm leading-snug text-muted-foreground">
          <StoreText text={action.payload.reason} />
        </p>
      )}

      {/* L'état signé : la seule marque d'accent de la carte. */}
      {decided && signed !== null && (
        <p className="num flex items-baseline gap-2 text-sm">
          <span aria-hidden className="size-2 shrink-0 self-center bg-signal" />
          <span>
            <span className="font-semibold">{formatQty(signed)} unités</span> validées
            {action.decided_by ? ` par ${action.decided_by}` : ''}
          </span>
        </p>
      )}

      {quickActions && !blocker && (
        <div className="flex gap-2">
          <Button
            size="sm"
            className="flex-1"
            disabled={busy}
            onClick={stop(() => decide(action, 'approve'))}
          >
            {busy ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
            Approuver {formatQty(action.payload.qty_q90)} unités
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={stop(() => decide(action, 'reject'))}>
            <XIcon />
            Refuser
          </Button>
        </div>
      )}
    </div>
  );
}

export interface ActionListProps {
  /** Actions to list (defaults to the current run's actions). */
  actions?: Action[];
  kind?: ActionKind;
  state?: StateId;
  /** Rayon (dept_id) of the item, e.g. "HOUSEHOLD_1". */
  deptId?: string;
  status?: ActionStatus | ActionStatus[];
  onSelect?: (actionId: string) => void;
  selectedActionId?: string | null;
  quickActions?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  className?: string;
}

/** List of DecisionCards filtered by kind / state / rayon / status, pending first. */
export function ActionList({
  actions: actionsProp,
  kind,
  state,
  deptId,
  status,
  onSelect,
  selectedActionId,
  quickActions,
  emptyTitle = 'Aucune décision',
  emptyDescription,
  className,
}: ActionListProps) {
  const { run } = useRunContext();
  const statuses = status === undefined ? null : Array.isArray(status) ? status : [status];
  const actions = sortActions(
    (actionsProp ?? run?.actions ?? []).filter(
      (a) =>
        (!kind || a.kind === kind) &&
        (!state || actionState(a) === state) &&
        (!deptId || deptOfItem(a.payload.item_id) === deptId) &&
        (!statuses || statuses.includes(a.status)),
    ),
  );

  if (actions.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} className={cn('p-6', className)} />;
  }
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {actions.map((a) => (
        <DecisionCard
          key={a.action_id}
          action={a}
          run={run}
          onSelect={onSelect}
          selected={a.action_id === selectedActionId}
          quickActions={quickActions}
        />
      ))}
    </div>
  );
}
