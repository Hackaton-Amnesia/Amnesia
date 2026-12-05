'use client';

import {
  CheckIcon,
  ChevronDownIcon,
  FactoryIcon,
  Loader2Icon,
  TruckIcon,
  XIcon,
} from 'lucide-react';
import type { KeyboardEvent, MouseEvent } from 'react';

import { useRunContext } from '@/components/providers/run-context';
import { ActionStatusBadge, ReliabilityBadge } from '@/components/shared/badges';
import { ItemName } from '@/components/shared/item-name';
import { formatQty, QtyRange } from '@/components/shared/qty-range';
import { StoreName } from '@/components/shared/store-name';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { EmptyState } from '@/components/shared/states';
import { Button } from '@/components/ui/button';
import { AGENT_LABELS, deptOfItem, STORE_INFO } from '@/lib/constants';
import type { Action, ActionKind, ActionStatus, Run, StateId, StoreId } from '@/lib/types';
import { cn } from '@/lib/utils';

import {
  ACTION_KIND_LABELS,
  actionRoute,
  actionState,
  decidedQty,
  decisionBlocker,
  serviceLevel,
  sortActions,
} from './decision-utils';
import { useDecide } from './use-decide';
import { BRANDS, itemLabel, itemName, withItemNames } from '@/lib/item-names';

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

const TRAILING_STOP = /^(de|du|des|d’|d'|à|au|aux|en|et|la|le|les|sans|avec|pour|édition)$/i;

/** « Désodorisant écologique » : fictitious brand and size dropped, 2–3 words, for one-line rows. */
export function shortItemName(itemId: string): string {
  const dept = itemId.split('_').slice(0, 2).join('_');
  let rest = itemName(itemId);
  const brand = (BRANDS[dept] ?? []).find((b) => rest.startsWith(`${b} `));
  if (brand) rest = rest.slice(brand.length + 1);
  const words = rest.split(' ').slice(0, 3);
  while (
    words.length > 1 &&
    (TRAILING_STOP.test(words.at(-1) ?? '') || /\d/.test(words.at(-1) ?? ''))
  )
    words.pop();
  const out = words.join(' ');
  return out.charAt(0).toUpperCase() + out.slice(1);
}

/** « Austin » : city only, for one-line rows. */
export function shortStore(id: string): string {
  return STORE_INFO[id as StoreId]?.city ?? id;
}

/** One-line summary: « Désodorisant écologique · Waco → Austin · 310 » + status. */
export function CompactDecisionRow({ action, className }: { action: Action; className?: string }) {
  const { from, to } = actionRoute(action);
  const qty = decidedQty(action) ?? action.payload.qty_median;
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5 text-sm', className)}>
      <span className="truncate font-medium" title={itemLabel(action.payload.item_id)}>
        {shortItemName(action.payload.item_id)}
      </span>
      <span className="shrink-0 text-muted-foreground">·</span>
      <span className="shrink-0 whitespace-nowrap">
        {shortStore(from)} → {shortStore(to)}
      </span>
      <span className="shrink-0 text-muted-foreground">·</span>
      <span className="num shrink-0 font-semibold">{formatQty(qty)}</span>
      <ActionStatusBadge status={action.status} className="ml-auto shrink-0" />
    </span>
  );
}

/** Compact row for lists; details (kind, full route, q90, reliability, reason) in a collapsible. */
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
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect?.(action.action_id);
    }
  };

  return (
    <Collapsible
      className={cn(
        'rounded-lg border bg-card transition-colors',
        action.status === 'pending' && 'border-primary/40',
        action.status === 'rejected' && 'opacity-70',
        selected && 'ring-2 ring-primary',
        className,
      )}
    >
      <div className="flex items-center gap-1 pr-1">
        <div
          role="button"
          tabIndex={0}
          onClick={() => onSelect?.(action.action_id)}
          onKeyDown={onKey}
          className="min-w-0 flex-1 cursor-pointer rounded-lg px-3 py-2 text-left hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <CompactDecisionRow action={action} />
        </div>
        <CollapsibleTrigger
          className="group shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label="Voir le détail"
          onClick={(e) => e.stopPropagation()}
        >
          <ChevronDownIcon className="size-4 transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="flex flex-col gap-2 border-t px-3 py-2 text-sm">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Icon className="size-3.5 shrink-0" />
          <span className="font-medium">{ACTION_KIND_LABELS[action.kind]}</span>
          <span>·</span>
          <span>{actionState(action)}</span>
          <span>·</span>
          <span>{AGENT_LABELS[action.payload.proposed_by] ?? action.payload.proposed_by}</span>
        </div>
        <div className="flex flex-wrap items-baseline gap-1.5">
          <StoreName id={from} />
          <span className="text-muted-foreground">→</span>
          <StoreName id={to} />
        </div>
        <ItemName id={action.payload.item_id} className="text-xs" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <QtyRange
            size="sm"
            median={action.payload.qty_median}
            q90={action.payload.qty_q90}
            edited={decidedQty(action)}
          />
          <ReliabilityBadge reliability={action.payload.reliability} />
        </div>
        <ServiceLevelLine action={action} />
        {action.payload.reason && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {withItemNames(action.payload.reason)}
          </p>
        )}
      </CollapsibleContent>
      {quickActions && !blocker && (
        <div className="flex gap-2 px-3 pb-2">
          <Button
            size="sm"
            className="flex-1"
            disabled={busy}
            onClick={stop(() => decide(action, 'approve'))}
          >
            {busy ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
            Approuver
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={stop(() => decide(action, 'reject'))}
          >
            <XIcon />
            Refuser
          </Button>
        </div>
      )}
    </Collapsible>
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
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
        className={cn('p-6', className)}
      />
    );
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

/** « 3 298 unités à 98 % de service » for an order that carries one; nothing otherwise. */
function ServiceLevelLine({ action }: { action: Action }) {
  const sl = serviceLevel(action);
  if (!sl) return null;
  return (
    <p className="num text-xs text-muted-foreground">
      <span className="font-semibold text-foreground">{formatQty(sl.qty)}</span> unités à {sl.pct} %
      de service : quantité signée par « Approuver ».
    </p>
  );
}
