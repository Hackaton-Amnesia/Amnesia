'use client';

// Decision sheet for one action (transfer or supplier order): the agent proposes, the human decides.
// Public API (imported by other views, keep stable):
//   DecisionPanel({ actionId, open, onOpenChange }), DecisionCard, ActionList.

import {
  CheckIcon,
  FactoryIcon,
  InfoIcon,
  Loader2Icon,
  PencilIcon,
  TruckIcon,
  XIcon,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { useRunContext } from '@/components/providers/run-context';
import { ActionStatusBadge, ReliabilityBadge, StateBadge } from '@/components/shared/badges';
import { QtyRange, formatQty } from '@/components/shared/qty-range';
import { EmptyState, LoadingState } from '@/components/shared/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { AGENT_LABELS, deptOfItem } from '@/lib/constants';
import type { Action, Run } from '@/lib/types';

import {
  ACTION_KIND_LABELS,
  RELIABILITY_EXPLANATIONS,
  actionRoute,
  actionState,
  decidedQty,
  decisionBlocker,
  serviceLevel,
} from './decision-utils';
import { useDecide } from './use-decide';
import { DeptName, ItemName } from '@/components/shared/item-name';
import { withItemNames } from '@/lib/item-names';

export {
  ActionList,
  DecisionCard,
  type ActionListProps,
  type DecisionCardProps,
} from './decision-card';

const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

export function DecisionPanel(props: {
  actionId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { actionId, open, onOpenChange } = props;
  const { run, isLoading } = useRunContext();
  const action = actionId ? run?.actions.find((a) => a.action_id === actionId) : undefined;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto data-[side=right]:sm:max-w-lg"
      >
        {action && run ? (
          // key: reset the edit form when another action is opened
          <DecisionBody
            key={action.action_id}
            action={action}
            run={run}
            onDone={() => onOpenChange(false)}
          />
        ) : (
          <>
            <SheetHeader>
              <SheetTitle>Décision</SheetTitle>
              <SheetDescription>
                Approuver, modifier ou refuser une proposition d’agent.
              </SheetDescription>
            </SheetHeader>
            <div className="p-4">
              {isLoading ? (
                <LoadingState label="Chargement de l’action…" rows={2} />
              ) : (
                <EmptyState
                  title="Action introuvable"
                  description={
                    actionId
                      ? `L’action ${actionId} n’existe pas dans l’exécution en cours.`
                      : 'Sélectionnez un flux sur le graphe ou une décision dans la liste.'
                  }
                />
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function DecisionBody({ action, run, onDone }: { action: Action; run: Run; onDone: () => void }) {
  const { decide, pendingActionId } = useDecide();
  const [editing, setEditing] = useState(false);
  const [qtyText, setQtyText] = useState(String(action.payload.qty_median));

  const p = action.payload;
  const sl = serviceLevel(action);
  const { from, to } = actionRoute(action);
  const blocker = decisionBlocker(action, run);
  const busy = pendingActionId === action.action_id;
  const disabled = !!blocker || busy;
  const qty = Number(qtyText);
  const qtyValid =
    qtyText.trim() !== '' && Number.isFinite(qty) && Number.isInteger(qty) && qty > 0;
  const Icon = action.kind === 'order' ? FactoryIcon : TruckIcon;
  const dept = deptOfItem(p.item_id);

  function submitEdit(e: FormEvent) {
    e.preventDefault();
    if (!qtyValid || disabled) return;
    decide(action, 'edit', qty, { onSuccess: onDone });
  }

  return (
    <>
      <SheetHeader className="gap-2 pr-12">
        <div className="flex flex-wrap items-center gap-2">
          <Icon className="size-5 text-muted-foreground" />
          <span className="text-sm font-medium text-muted-foreground">
            {ACTION_KIND_LABELS[action.kind]}
          </span>
          <StateBadge state={actionState(action)} full />
          <ActionStatusBadge status={action.status} />
        </div>
        <SheetTitle className="num flex items-baseline gap-2 text-2xl">
          <span>{from}</span>
          <span className="text-muted-foreground">→</span>
          <span>{to}</span>
        </SheetTitle>
        <SheetDescription className="num">
          <ItemName id={p.item_id} /> · rayon <DeptName id={dept} />
        </SheetDescription>
      </SheetHeader>

      <div className="flex flex-col gap-5 px-4 pb-4">
        <section className="flex flex-col gap-1 rounded-lg border bg-muted/30 p-4">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Quantité proposée
          </span>
          <QtyRange
            size="lg"
            median={p.qty_median}
            q90={p.qty_q90}
            edited={decidedQty(action)}
            unit="unités"
          />
          <span className="text-xs text-muted-foreground">
            La médiane couvre la demande prévue une fois sur deux ; le q90 couvre 9 cas sur 10.
          </span>
          {sl && (
            <span className="num mt-2 text-sm">
              Niveau de service visé : <span className="font-semibold">{sl.pct} %</span>. À ce
              niveau, il faut commander <span className="font-semibold">{formatQty(sl.qty)} unités</span>{' '}
              (demande prévue à {sl.pct} %, moins le stock et les transferts approuvés). C’est la
              quantité signée par « Approuver ».
            </span>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">Fiabilité de la prévision</span>
            <ReliabilityBadge reliability={p.reliability} />
          </div>
          <p className="text-sm text-muted-foreground">{RELIABILITY_EXPLANATIONS[p.reliability]}</p>
        </section>

        <section className="flex flex-col gap-2">
          <span className="text-sm font-medium">Raison de l’agent</span>
          <blockquote className="border-l-2 border-primary/50 pl-3 text-sm leading-relaxed">
            {withItemNames(p.reason)}
          </blockquote>
        </section>

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Proposé par</dt>
          <dd>{AGENT_LABELS[p.proposed_by] ?? p.proposed_by}</dd>
          <dt className="text-muted-foreground">Prévision</dt>
          <dd className="num truncate font-mono text-xs leading-5" title={p.forecast_id}>
            {p.forecast_id}
          </dd>
          <dt className="text-muted-foreground">Action</dt>
          <dd className="num font-mono text-xs leading-5">{action.action_id}</dd>
          {action.decided_at && (
            <>
              <dt className="text-muted-foreground">Décidée</dt>
              <dd>
                {dateFmt.format(new Date(action.decided_at))}
                {action.decided_by ? ` par ${action.decided_by}` : ''}
                {decidedQty(action) ? ` · ${formatQty(decidedQty(action) ?? 0)} unités` : ''}
              </dd>
            </>
          )}
        </dl>
      </div>

      <Separator />

      <SheetFooter className="gap-3">
        {blocker && (
          <p className="flex items-start gap-2 rounded-md bg-muted p-2 text-sm text-muted-foreground">
            <InfoIcon className="mt-0.5 size-4 shrink-0" />
            {blocker}
          </p>
        )}
        {editing && !blocker ? (
          <form onSubmit={submitEdit} className="flex flex-col gap-2">
            <Label htmlFor="decision-qty">Quantité validée (unités)</Label>
            <div className="flex gap-2">
              <Input
                id="decision-qty"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                autoFocus
                value={qtyText}
                onChange={(e) => setQtyText(e.target.value)}
                aria-invalid={!qtyValid}
                className="num h-10 text-lg"
              />
              <Button type="submit" size="lg" className="h-10" disabled={!qtyValid || disabled}>
                {busy ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
                Valider {qtyValid ? formatQty(qty) : ''}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="lg"
                className="h-10"
                onClick={() => setEditing(false)}
              >
                Annuler
              </Button>
            </div>
            {!qtyValid && (
              <p className="text-sm text-destructive">Entrez un nombre entier supérieur à 0.</p>
            )}
            <p className="text-xs text-muted-foreground">
              Proposition de l’agent : {formatQty(p.qty_median)} (médiane) · {formatQty(p.qty_q90)}{' '}
              (q90){sl ? ` · ${formatQty(sl.qty)} (${sl.pct} % de service)` : ''}.
            </p>
          </form>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            <Button
              size="lg"
              className="h-11 text-base"
              disabled={disabled}
              onClick={() => decide(action, 'approve', undefined, { onSuccess: onDone })}
            >
              {busy ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
              Approuver
            </Button>
            <Button
              size="lg"
              variant="outline"
              className="h-11 text-base"
              disabled={disabled}
              onClick={() => setEditing(true)}
            >
              <PencilIcon />
              Modifier
            </Button>
            <Button
              size="lg"
              variant="destructive"
              className="h-11 text-base"
              disabled={disabled}
              onClick={() => decide(action, 'reject', undefined, { onSuccess: onDone })}
            >
              <XIcon />
              Refuser
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Rien ne part sans votre signature. Une action approuvée est exécutée dans un bac à sable.
        </p>
      </SheetFooter>
    </>
  );
}
