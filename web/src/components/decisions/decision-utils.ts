// Pure helpers shared by the decision panel, cards and lists.

import { ACTION_STATUS_LABELS, RUN_STATUS_LABELS, stateOfStore } from '@/lib/constants';
import type { Action, ActionKind, ActionStatus, Reliability, Run, RunStatus, StateId } from '@/lib/types';

export const ACTION_KIND_LABELS: Record<ActionKind, string> = {
  transfer: 'Transfert',
  order: 'Commande fournisseur',
};

/** One-line explanation of the reliability verdict (decided in code, AGENTS.md §4). */
export const RELIABILITY_EXPLANATIONS: Record<Reliability, string> = {
  reliable:
    'Sur les 28 jours cachés du backtest, la prévision fait mieux que le naïf saisonnier (MASE < 1) et la vraie demande tombe dans la fourchette q10–q90 entre 70 et 90 % du temps.',
  watch:
    'Une seule des deux conditions tient : soit la prévision bat le naïf saisonnier (MASE < 1), soit la couverture q10–q90 est entre 70 et 90 %. À vérifier avant d’engager plus.',
  unreliable:
    'Ni l’une ni l’autre : la prévision ne bat pas le naïf saisonnier et la fourchette q10–q90 couvre mal la vraie demande. L’agent le dit et reste prudent.',
};

/** Store receiving the goods. */
export function actionTarget(a: Action): string {
  return a.kind === 'transfer' ? a.payload.to_store : a.payload.store_id;
}

/** "TX_1 → TX_3" or "Fournisseurs → TX_3". */
export function actionRoute(a: Action): { from: string; to: string } {
  return a.kind === 'transfer'
    ? { from: a.payload.from_store, to: a.payload.to_store }
    : { from: 'Fournisseurs', to: a.payload.store_id };
}

export function actionState(a: Action): StateId {
  return stateOfStore(actionTarget(a));
}

/** Run status during which this kind of action can be decided. */
export const DECISION_STAGE: Record<ActionKind, RunStatus> = {
  transfer: 'awaiting_state_approval',
  order: 'awaiting_supervisor_approval',
};

const STATUS_ORDER: RunStatus[] = [
  'forecasting',
  'state_planning',
  'awaiting_state_approval',
  'supervising',
  'awaiting_supervisor_approval',
  'done',
];

export function runStepIndex(status: RunStatus): number {
  return STATUS_ORDER.indexOf(status);
}

/** Why this action cannot be decided right now, or null when it can. */
export function decisionBlocker(action: Action, run: Pick<Run, 'status'> | undefined): string | null {
  if (action.status !== 'pending')
    return `Déjà décidée : ${ACTION_STATUS_LABELS[action.status].toLowerCase()}.`;
  if (!run) return 'Exécution en cours de chargement.';
  const stage = DECISION_STAGE[action.kind];
  if (run.status === stage) return null;
  const who = action.kind === 'transfer' ? 'Les transferts' : 'Les commandes fournisseur';
  const before = runStepIndex(run.status) < runStepIndex(stage);
  return before
    ? `${who} se valident à l’étape « ${RUN_STATUS_LABELS[stage]} » (étape actuelle : ${RUN_STATUS_LABELS[run.status]}).`
    : `L’étape de validation est close (étape actuelle : ${RUN_STATUS_LABELS[run.status]}).`;
}

const STATUS_RANK: Record<ActionStatus, number> = {
  pending: 0,
  approved: 1,
  executed_sandbox: 1,
  rejected: 2,
};

/** Pending first, then transfers before orders, then by action id. */
export function sortActions(actions: Action[]): Action[] {
  return [...actions].sort(
    (a, b) =>
      STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
      (a.kind === b.kind ? 0 : a.kind === 'transfer' ? -1 : 1) ||
      a.action_id.localeCompare(b.action_id),
  );
}

/** Final quantity: human edit if any, else the agent's median. */
export function actionQty(a: Action): number {
  return a.qty_final ?? a.payload.qty_median;
}
