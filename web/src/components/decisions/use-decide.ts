'use client';

import { toast } from 'sonner';

import { useRunContext } from '@/components/providers/run-context';
import { formatQty } from '@/components/shared/qty-range';
import { useDecision } from '@/hooks/queries';
import { DEFAULT_DECIDER } from '@/lib/constants';
import type { Action, DecisionKind } from '@/lib/types';

import { ACTION_KIND_LABELS, actionQty, actionRoute } from './decision-utils';

/** useDecision bound to the current run, with French toasts. */
export function useDecide() {
  const { runId } = useRunContext();
  const mutation = useDecision(runId);

  function decide(action: Action, decision: DecisionKind, qty?: number, opts?: { onSuccess?: () => void }) {
    const { from, to } = actionRoute(action);
    const what = `${ACTION_KIND_LABELS[action.kind]} ${from} → ${to} (${action.payload.item_id})`;
    mutation.mutate(
      {
        actionId: action.action_id,
        decision: { decision, by: DEFAULT_DECIDER, ...(decision === 'edit' ? { qty } : {}) },
      },
      {
        onSuccess: (updated) => {
          const e = action.kind === 'order' ? 'e' : ''; // « commande » is feminine
          if (decision === 'reject') toast.success(`${what} refusé${e}`);
          else if (decision === 'edit') toast.success(`${what} approuvé${e} à ${formatQty(qty ?? 0)} unités`);
          // real API keeps qty_q90 on approve: show what was actually signed
          else toast.success(`${what} approuvé${e} à ${formatQty(actionQty(updated))} unités`);
          opts?.onSuccess?.();
        },
        onError: (err) => {
          toast.error('La décision n’a pas été enregistrée', {
            description: err instanceof Error ? err.message : String(err),
          });
        },
      },
    );
  }

  return {
    decide,
    isPending: mutation.isPending,
    /** action_id of the decision in flight (to show a spinner on the right card). */
    pendingActionId: mutation.isPending ? (mutation.variables?.actionId ?? null) : null,
  };
}
