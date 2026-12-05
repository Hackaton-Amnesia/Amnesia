import type {
  ActionStatus,
  AgentModel,
  CatId,
  DeptId,
  Reliability,
  RunStatus,
  StateId,
  StoreId,
} from './types';

export const STATES: StateId[] = ['CA', 'TX', 'WI'];

export const STATE_LABELS: Record<StateId, string> = {
  CA: 'Californie',
  TX: 'Texas',
  WI: 'Wisconsin',
};

export const STORES_BY_STATE: Record<StateId, StoreId[]> = {
  CA: ['CA_1', 'CA_2', 'CA_3', 'CA_4'],
  TX: ['TX_1', 'TX_2', 'TX_3'],
  WI: ['WI_1', 'WI_2', 'WI_3'],
};

export const STORES: StoreId[] = STATES.flatMap((s) => STORES_BY_STATE[s]);

/**
 * Human-friendly store names (fictitious stores, real cities). The city matches `hq.stores.city`
 * in the per-store databases (PR #18); the neighbourhood makes a store name. Always show the id too.
 */
export const STORE_INFO: Record<StoreId, { city: string; name: string }> = {
  CA_1: { city: 'Fresno', name: 'Tower District' },
  CA_2: { city: 'Sacramento', name: 'Midtown' },
  CA_3: { city: 'San José', name: 'Willow Glen' },
  CA_4: { city: 'Bakersfield', name: 'Rosedale' },
  TX_1: { city: 'Waco', name: 'Castle Heights' },
  TX_2: { city: 'San Antonio', name: 'Alamo Heights' },
  TX_3: { city: 'Austin', name: 'Mueller' },
  WI_1: { city: 'Madison', name: 'Atwood' },
  WI_2: { city: 'Green Bay', name: 'Allouez' },
  WI_3: { city: 'Eau Claire', name: 'Third Ward' },
};

/** « Austin · Mueller » (no id). */
export function storeName(id: string): string {
  const info = STORE_INFO[id as StoreId];
  return info ? `${info.city} · ${info.name}` : id;
}

/** « Austin · Mueller (TX_3) » — default label wherever a store is named. */
export function storeLabel(id: string): string {
  const info = STORE_INFO[id as StoreId];
  return info ? `${info.city} · ${info.name} (${id})` : id;
}

/** « Texas · Austin · Mueller » — long form for headers and tooltips. */
export function storeLongLabel(id: string): string {
  const info = STORE_INFO[id as StoreId];
  const state = id.split('_')[0] as StateId;
  return info ? `${STATE_LABELS[state] ?? state} · ${info.city} · ${info.name}` : id;
}

export function stateOfStore(storeId: string): StateId {
  return storeId.slice(0, 2) as StateId;
}

export function isStoreId(value: string): value is StoreId {
  return (STORES as string[]).includes(value);
}

export const CATS: CatId[] = ['FOODS', 'HOBBIES', 'HOUSEHOLD'];

export const CAT_LABELS: Record<CatId, string> = {
  FOODS: 'Alimentaire',
  HOBBIES: 'Loisirs',
  HOUSEHOLD: 'Maison',
};

export const DEPTS: DeptId[] = [
  'FOODS_1',
  'FOODS_2',
  'FOODS_3',
  'HOBBIES_1',
  'HOBBIES_2',
  'HOUSEHOLD_1',
  'HOUSEHOLD_2',
];

export function catOfDept(deptId: string): CatId {
  return deptId.replace(/_\d+$/, '') as CatId;
}

/** "FOODS_3_090" -> "FOODS_3" */
export function deptOfItem(itemId: string): string {
  return itemId.replace(/_\d+$/, '');
}

export function isDeptId(value: string): value is DeptId {
  return (DEPTS as string[]).includes(value);
}

export function deptLabel(deptId: string): string {
  const cat = catOfDept(deptId);
  const n = deptId.split('_').pop();
  return `${CAT_LABELS[cat] ?? cat} ${n}`;
}

/**
 * State colors (consistent everywhere: badges, graph groups, charts).
 * Tailwind classes use the CSS variables defined in globals.css.
 */
export const STATE_COLORS: Record<StateId, { hex: string; badge: string; border: string }> = {
  CA: {
    hex: '#2563eb',
    badge: 'bg-state-ca/10 text-state-ca',
    border: 'border-state-ca',
  },
  TX: {
    hex: '#7c3aed',
    badge: 'bg-state-tx/10 text-state-tx',
    border: 'border-state-tx',
  },
  WI: {
    hex: '#0d9488',
    badge: 'bg-state-wi/10 text-state-wi',
    border: 'border-state-wi',
  },
};

export const RELIABILITY_LABELS: Record<Reliability, string> = {
  reliable: 'fiable',
  watch: 'à surveiller',
  unreliable: 'pas fiable',
};

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  forecasting: 'Prévision en cours',
  state_planning: 'Agents d’État au travail',
  awaiting_state_approval: 'Transferts à valider',
  supervising: 'Superviseur au travail',
  awaiting_supervisor_approval: 'Commandes à valider',
  done: 'Terminée',
  failed: 'Échec',
};

export const ACTION_STATUS_LABELS: Record<ActionStatus, string> = {
  pending: 'En attente',
  approved: 'Approuvée',
  rejected: 'Refusée',
  executed_sandbox: 'Exécutée (bac à sable)',
  superseded: 'Remplacée',
};

export const AGENT_LABELS: Record<string, string> = {
  forecast_chain: 'Chaîne de prévision',
  forecast_pipeline: 'Chaîne de prévision',
  human: 'Validation humaine',
  timestral: 'Timestral',
  state_agent_CA: 'Agent État Californie',
  state_agent_TX: 'Agent État Texas',
  state_agent_WI: 'Agent État Wisconsin',
  supervisor: 'Superviseur',
};

export const AGENT_MODELS: AgentModel[] = ['mistral-small-latest', 'mistral-large-4'];

/** Statuses during which the backend is working and the UI should poll. */
export const ACTIVE_RUN_STATUSES: RunStatus[] = ['forecasting', 'state_planning', 'supervising'];

/** Arrêts humains (`awaiting_*`) : on interroge plus lentement, pour voir une décision prise ailleurs. */
export function isAwaitingHuman(status: RunStatus): boolean {
  return status.startsWith('awaiting');
}

/** Default human signature sent with decisions. */
export const DEFAULT_DECIDER = 'responsable';

export const SUPPLIER_NODE_ID = 'supplier';
