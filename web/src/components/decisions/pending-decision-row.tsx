'use client';

// Compact, detailed row for the « Décisions en attente » list of the logistician screen:
// product · route · median / q90 · days to stockout · reliability · agent · Approuver / Refuser,
// and a chevron revealing the agent's reason + the 3 key facts (stock, besoin 28 j, excédent).
// Imported by path (not via the decisions index) to keep the decision-inspector import one-way.

import { CheckIcon, ChevronDownIcon, Loader2Icon, XIcon } from 'lucide-react';
import { useState, type KeyboardEvent, type MouseEvent } from 'react';

import { AgentBadge } from '@/components/decision-inspector/agent-badge';
import { useDecisionStory } from '@/components/decision-inspector/use-decision-story';
import { useRunContext } from '@/components/providers/run-context';
import { ReliabilityBadge } from '@/components/shared/badges';
import { formatQty } from '@/components/shared/qty-range';
import { EmptyState } from '@/components/shared/states';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { deptOfItem, stateOfStore } from '@/lib/constants';
import { itemLabel, withItemNames } from '@/lib/item-names';
import type { Action, Run, StateId } from '@/lib/types';
import { cn } from '@/lib/utils';

import { shortItemName, shortStore } from './decision-card';
import {
  actionState,
  actionTarget,
  decisionBlocker,
  serviceLevel,
  sortActions,
} from './decision-utils';
import { useDecide } from './use-decide';

/** Days before stockout at the receiving store for this item, from the run's alerts. */
function stockoutDays(a: Action, run: Run | undefined): number | null {
  const store = actionTarget(a);
  const item = a.payload.item_id;
  const alert = run?.stockout_alerts?.find((x) => x.store_id === store && x.item_id === item);
  if (alert) return alert.days_to_stockout;
  const st = run?.states[stateOfStore(store)];
  return (
    st?.alerts.find((x) => x.store_id === store && x.item_id === item)?.days_to_stockout ?? null
  );
}

/** Reason + key facts, mounted only when the row is expanded (it loads the store items). */
function PendingDecisionDetails({ action }: { action: Action }) {
  const story = useDecisionStory(action.action_id);
  const facts = story?.keyFacts ?? [];
  return (
    <div className="flex flex-col gap-2">
      {action.payload.reason && (
        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {withItemNames(action.payload.reason)}
        </p>
      )}
      {facts.length > 0 ? (
        <dl className="num flex flex-wrap gap-x-5 gap-y-1 text-xs">
          {facts.map((f) => (
            <div key={f.label} className="flex items-baseline gap-1.5">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd
                className={cn(
                  'font-semibold',
                  f.tone === 'bad' && 'text-unreliable',
                  f.tone === 'good' && 'text-reliable',
                )}
              >
                {f.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-xs text-muted-foreground">
          {story ? 'Stock et besoin : pas encore fournis par l’API.' : 'Chargement des chiffres…'}
        </p>
      )}
    </div>
  );
}

export function PendingDecisionRow({
  action,
  run,
  onSelect,
  selected,
}: {
  action: Action;
  run: Run | undefined;
  onSelect?: (actionId: string) => void;
  selected?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { decide, pendingActionId } = useDecide();
  const blocker = decisionBlocker(action, run);
  const busy = pendingActionId === action.action_id;
  const p = action.payload;
  const sl = serviceLevel(action);
  const from = action.kind === 'transfer' ? shortStore(action.payload.from_store) : 'Fournisseur';
  const days = stockoutDays(action, run);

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
      open={open}
      onOpenChange={setOpen}
      className={cn(
        'rounded-lg border bg-card transition-colors',
        action.status === 'pending' && 'border-primary/40',
        selected && 'ring-2 ring-primary',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
        <div
          role="button"
          tabIndex={0}
          onClick={() => onSelect?.(action.action_id)}
          onKeyDown={onKey}
          className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-md text-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          title="Ouvrir l’inspecteur de décision"
        >
          <span className="truncate font-medium" title={itemLabel(p.item_id)}>
            {shortItemName(p.item_id)}
          </span>
          <span className="text-muted-foreground">·</span>
          <span className="whitespace-nowrap">
            {from} → {shortStore(actionTarget(action))}
          </span>
          <span className="text-muted-foreground">·</span>
          <span className="num whitespace-nowrap">
            <span className="font-semibold">{formatQty(p.qty_median)}</span>
            <span className="text-muted-foreground"> médiane / </span>
            {formatQty(p.qty_q90)}
            <span className="text-muted-foreground"> q90</span>
          </span>
          {sl && (
            <>
              <span className="text-muted-foreground">·</span>
              <span className="num whitespace-nowrap" title="Quantité signée par « Approuver »">
                <span className="font-semibold">{formatQty(sl.qty)}</span>
                <span className="text-muted-foreground"> à {sl.pct} % de service</span>
              </span>
            </>
          )}
          {days !== null && (
            <>
              <span className="text-muted-foreground">·</span>
              <span
                className={cn(
                  'num whitespace-nowrap',
                  days <= 14 ? 'font-medium text-unreliable' : 'text-muted-foreground',
                )}
              >
                rupture dans {days} j
              </span>
            </>
          )}
          <ReliabilityBadge reliability={p.reliability} variant="quiet" explain={false} />
          <AgentBadge agent={p.proposed_by} />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {!blocker && (
            <>
              <Button size="sm" disabled={busy} onClick={stop(() => decide(action, 'approve'))}>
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
            </>
          )}
          <CollapsibleTrigger
            className="group cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Voir la raison de l’agent et les chiffres clés"
          >
            <ChevronDownIcon className="size-4 transition-transform group-data-[state=open]:rotate-180" />
          </CollapsibleTrigger>
        </div>
      </div>
      <CollapsibleContent className="border-t px-3 py-2">
        {open && <PendingDecisionDetails action={action} />}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Pending decisions of the current run, filtered by state / rayon. */
export function PendingDecisionList({
  state,
  deptId,
  onSelect,
  selectedActionId,
  emptyTitle = 'Aucune décision en attente',
  emptyDescription,
  className,
}: {
  state?: StateId;
  deptId?: string;
  onSelect?: (actionId: string) => void;
  selectedActionId?: string | null;
  emptyTitle?: string;
  emptyDescription?: string;
  className?: string;
}) {
  const { run } = useRunContext();
  const actions = sortActions(
    (run?.actions ?? []).filter(
      (a) =>
        a.status === 'pending' &&
        (!state || actionState(a) === state) &&
        (!deptId || deptOfItem(a.payload.item_id) === deptId),
    ),
  );
  if (actions.length === 0)
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
        className={cn('p-6', className)}
      />
    );
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {actions.map((a) => (
        <PendingDecisionRow
          key={a.action_id}
          action={a}
          run={run}
          onSelect={onSelect}
          selected={a.action_id === selectedActionId}
        />
      ))}
    </div>
  );
}
