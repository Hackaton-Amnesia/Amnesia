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
  CA: { hex: '#2563eb', badge: 'bg-state-ca/10 text-state-ca', border: 'border-state-ca' },
  TX: { hex: '#d97706', badge: 'bg-state-tx/10 text-state-tx', border: 'border-state-tx' },
  WI: { hex: '#059669', badge: 'bg-state-wi/10 text-state-wi', border: 'border-state-wi' },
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

/** Default human signature sent with decisions. */
export const DEFAULT_DECIDER = 'responsable';

export const SUPPLIER_NODE_ID = 'supplier';
