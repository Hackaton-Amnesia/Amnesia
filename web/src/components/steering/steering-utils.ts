// Pure helpers for the steering components (labels, agents, suggestions, before → after diff).

import { ACTION_KIND_LABELS } from '@/components/decisions/decision-utils';
import { formatQty } from '@/components/shared/qty-range';
import { storeLabel } from '@/lib/constants';
import type { Action, ActionStatus } from '@/lib/types';

/** Status labels including the steering status (same text as ACTION_STATUS_LABELS.superseded). */
export const STEERING_STATUS_LABELS: Partial<Record<ActionStatus, string>> = {
  superseded: 'Remplacée',
};

/** Agents a human can give standing instructions to (agent console « Consignes » tab). */
export const STEERABLE_AGENTS = ['state_agent_CA', 'state_agent_TX', 'state_agent_WI', 'supervisor'] as const;

export const INSTRUCTION_PLACEHOLDERS: Record<string, string> = {
  state_agent_CA:
    'Ex. « Garde toujours 2 semaines de stock dans le magasin source. Sous 50 unités, préfère attendre la prochaine exécution. »',
  state_agent_TX:
    'Ex. « Ne vide jamais Waco · Castle Heights (TX_1) sous 14 jours de couverture. Préfère San Antonio comme source. »',
  state_agent_WI: 'Ex. « Sur une prévision pas fiable, propose au plus la médiane, jamais le q90. »',
  supervisor: 'Ex. « Passe en urgent toute commande alimentaire dont la rupture est prévue sous 7 jours. »',
};

export const SEND_PLACEHOLDER =
  'Écrivez à l’agent : “garde 2 semaines de stock à Waco”, “passe en commande fournisseur”, “pourquoi 310 ?”';

/** 4 suggestions adapted to the action; they fill the textarea, they are never sent directly. */
export function steeringSuggestions(a: Action): string[] {
  const med = formatQty(a.payload.qty_median);
  if (a.kind === 'transfer') {
    return [
      `Garde 2 semaines de stock à ${storeLabel(a.payload.from_store)}`,
      'Passe en commande fournisseur urgente',
      `Pourquoi ${med} ?`,
      'Réduis de 30 %',
    ];
  }
  return ['Passe-la en urgent', 'Vise 98 % de niveau de service', `Pourquoi ${med} ?`, 'Réduis de moitié'];
}

export interface DiffRow {
  label: string;
  before: string;
  after: string;
  changed: boolean;
}

function kindText(a: Action): string {
  return `${ACTION_KIND_LABELS[a.kind]}${a.urgent ? (a.kind === 'order' ? ' urgente' : ' express') : ''}`;
}

function sourceText(a: Action): string {
  return a.kind === 'transfer' ? storeLabel(a.payload.from_store) : 'Fournisseur';
}

function targetText(a: Action): string {
  return storeLabel(a.kind === 'transfer' ? a.payload.to_store : a.payload.store_id);
}

function qtyText(a: Action): string {
  return `${formatQty(a.payload.qty_median)} (q90 ${formatQty(a.payload.qty_q90)})`;
}

/** Before → after rows of a revision: quantity, source, destination, kind. */
export function revisionDiff(before: Action, after: Action): DiffRow[] {
  const row = (label: string, f: (a: Action) => string): DiffRow => {
    const b = f(before);
    const n = f(after);
    return { label, before: b, after: n, changed: b !== n };
  };
  return [row('Quantité', qtyText), row('Source', sourceText), row('Destination', targetText), row('Type', kindText)];
}

/** « Maria » from « Révisé à la demande de Maria : … » when the old action is not at hand. */
export function revisionAuthor(a: Action): string | null {
  const m = /^Révisé à la demande de (.+?) :/.exec(a.payload.reason);
  return m ? m[1] : null;
}

export function formatDateTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
