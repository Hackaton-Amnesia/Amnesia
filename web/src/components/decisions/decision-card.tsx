'use client';

import { CheckIcon, FactoryIcon, Loader2Icon, TruckIcon, XIcon } from 'lucide-react';
import type { KeyboardEvent, MouseEvent } from 'react';

import { useRunContext } from '@/components/providers/run-context';
import { ActionStatusBadge, ReliabilityBadge } from '@/components/shared/badges';
import { QtyRange } from '@/components/shared/qty-range';
import { EmptyState } from '@/components/shared/states';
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

/** Compact card for lists: kind, route, item, médiane · q90, reliability, status. */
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

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect?.(action.action_id)}
      onKeyDown={onKey}
      className={cn(
        'flex cursor-pointer flex-col gap-2 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        action.status === 'pending' && 'border-primary/40',
        action.status === 'rejected' && 'opacity-70',
        selected && 'ring-2 ring-primary',
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="text-xs font-medium text-muted-foreground">{ACTION_KIND_LABELS[action.kind]}</span>
        <ActionStatusBadge status={action.status} className="ml-auto" />
      </div>
      <div className="num flex items-baseline gap-1.5 text-base font-semibold">
        <span>{from}</span>
        <span className="text-muted-foreground">→</span>
        <span>{to}</span>
        <span
          className="ml-auto truncate text-xs font-normal text-muted-foreground"
          title={action.payload.item_id}
        >
          {action.payload.item_id}
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <QtyRange
          size="sm"
          median={action.payload.qty_median}
          q90={action.payload.qty_q90}
          edited={decidedQty(action)}
        />
        <ReliabilityBadge reliability={action.payload.reliability} />
      </div>
      {quickActions && !blocker && (
        <div className="flex gap-2">
          <Button
            size="sm"
            className="flex-1"
            disabled={busy}
            onClick={stop(() => decide(action, 'approve'))}
          >
            {busy ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
            Approuver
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
