'use client';

// « Décision humaine » block of the decision inspector: Approuver / Modifier (qty) / Refuser via use-decide,
// disabled with the reason when the action cannot be decided, then who / when / qty once decided.
// Kept in its own file so steering (instruction to the agent, change source store, transfer -> order)
// can extend it without touching the rest of the inspector.

import { CheckIcon, Loader2Icon, PencilIcon, XIcon } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { decidedQty, decisionBlocker } from '@/components/decisions/decision-utils';
import { useDecide } from '@/components/decisions/use-decide';
import { formatQty } from '@/components/shared/qty-range';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { IS_MOCK } from '@/lib/api';
import type { Action, Run } from '@/lib/types';
import { cn } from '@/lib/utils';

import type { HumanDecision } from './types';

const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

export interface HumanDecisionBlockProps {
  /** Action being decided (fresh from the run: re-rendered after each decision). */
  action: Action;
  /** Current run: its status decides whether the action can be decided now (decisionBlocker). */
  run: Run;
  /** Decision already taken (DecisionStory.humanDecision), null while pending. */
  humanDecision: HumanDecision | null;
  /** Called after a decision is recorded. */
  onDecided?: () => void;
}

export function HumanDecisionBlock({ action, run, humanDecision, onDecided }: HumanDecisionBlockProps) {
  const { decide, pendingActionId } = useDecide();
  const [editing, setEditing] = useState(false);
  const [qtyText, setQtyText] = useState(String(action.payload.qty_median));
  const p = action.payload;
  const blocker = decisionBlocker(action, run);
  const busy = pendingActionId === action.action_id;
  const disabled = !!blocker || busy;
  const qty = Number(qtyText);
  const qtyValid = qtyText.trim() !== '' && Number.isInteger(qty) && qty > 0;
  const h = humanDecision;

  function submitEdit(e: FormEvent) {
    e.preventDefault();
    if (!qtyValid || disabled) return;
    decide(action, 'edit', qty, {
      onSuccess: () => {
        setEditing(false);
        onDecided?.();
      },
    });
  }

  if (h) {
    const rejected = action.status === 'rejected';
    const signed = decidedQty(action);
    return (
      <div
        className={cn(
          'flex flex-col gap-1 rounded-lg border p-4',
          rejected ? 'border-unreliable/40 bg-unreliable/5' : 'border-reliable/40 bg-reliable/5',
        )}
      >
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span className={cn('text-xl font-semibold', rejected ? 'text-unreliable' : 'text-reliable')}>
            {h.status}
          </span>
          {signed !== null && !rejected && (
            <span className="num text-2xl font-semibold">{formatQty(signed)} unités</span>
          )}
        </div>
        <span className="text-sm text-muted-foreground">
          {h.by ? `par ${h.by}` : 'signataire non fourni par l’API'}
          {h.at ? ` · ${dateFmt.format(new Date(h.at))}` : ''}
          {action.decision === 'approve' && signed === p.qty_q90 ? ' · approuvée au q90' : ''}
          {action.decision === 'edit' || action.qty_final ? ' · quantité modifiée par l’humain' : ''}
        </span>
        <span className="font-medium">
          {rejected ? 'Rien n’a été exécuté.' : 'Exécutée dans le bac à sable : aucun stock réel n’a bougé.'}
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {blocker && (
        <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">Décision indisponible : {blocker}</p>
      )}
      {editing && !blocker ? (
        <form onSubmit={submitEdit} className="flex flex-col gap-2">
          <Label htmlFor="inspector-qty" className="text-base">
            Quantité validée (unités)
          </Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="inspector-qty"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              autoFocus
              value={qtyText}
              onChange={(e) => setQtyText(e.target.value)}
              aria-invalid={!qtyValid}
              className="num h-11 w-36 text-xl"
            />
            <Button type="submit" size="lg" className="h-11 text-base" disabled={!qtyValid || disabled}>
              {busy ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
              Valider {qtyValid ? formatQty(qty) : ''}
            </Button>
            <Button type="button" variant="ghost" size="lg" className="h-11" onClick={() => setEditing(false)}>
              Annuler
            </Button>
          </div>
          {!qtyValid && <p className="text-sm text-destructive">Entrez un nombre entier supérieur à 0.</p>}
          <p className="num text-sm text-muted-foreground">
            Proposition de l’agent : {formatQty(p.qty_median)} (médiane) · {formatQty(p.qty_q90)} (q90).
          </p>
        </form>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          <Button
            size="lg"
            className="h-12 text-base"
            disabled={disabled}
            onClick={() => decide(action, 'approve', undefined, { onSuccess: onDecided })}
          >
            {busy ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
            Approuver
          </Button>
          <Button
            size="lg"
            variant="outline"
            className="h-12 text-base"
            disabled={disabled}
            onClick={() => setEditing(true)}
          >
            <PencilIcon />
            Modifier
          </Button>
          <Button
            size="lg"
            variant="destructive"
            className="h-12 text-base"
            disabled={disabled}
            onClick={() => decide(action, 'reject', undefined, { onSuccess: onDecided })}
          >
            <XIcon />
            Refuser
          </Button>
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        L’agent ne fait que proposer. Une action approuvée est exécutée dans un bac à sable.
        {!IS_MOCK && ' Sur l’API réelle, « Approuver » signe la quantité q90.'}
      </p>
    </div>
  );
}
