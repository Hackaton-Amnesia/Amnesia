// Formatting helpers shared by the agent console and the timeline (French locale).

import { AGENT_LABELS, STATE_COLORS } from '@/lib/constants';
import type { StateId } from '@/lib/types';

const nf = (min: number, max: number) =>
  new Intl.NumberFormat('fr-FR', { minimumFractionDigits: min, maximumFractionDigits: max });

const NF0 = nf(0, 0);
const NF1 = nf(1, 1);
const NF3 = nf(3, 3);

/** 1840 -> "1,8 s" ; 72000 -> "1 min 12 s" ; 420 -> "420 ms" */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 s';
  if (ms < 1000) return `${NF0.format(ms)} ms`;
  if (ms < 60_000) return `${NF1.format(ms / 1000)} s`;
  if (ms < 3_600_000) {
    const m = Math.floor(ms / 60_000);
    const s = Math.round((ms % 60_000) / 1000);
    return s ? `${m} min ${String(s).padStart(2, '0')} s` : `${m} min`;
  }
  const h = Math.floor(ms / 3_600_000);
  const m = Math.round((ms % 3_600_000) / 60_000);
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

/** 0.071 -> "0,071 $" */
export function formatCost(usd: number | null | undefined): string {
  return `${NF3.format(usd ?? 0)} $`;
}

export function formatInt(n: number | null | undefined): string {
  return NF0.format(n ?? 0);
}

/** "8 210 → 1 340" (tokens in → out), or "—" when no LLM tokens. */
export function formatTokens(tin?: number | null, tout?: number | null): string {
  if (!tin && !tout) return '—';
  return `${formatInt(tin)} → ${formatInt(tout)}`;
}

export function agentLabel(agent: string | null | undefined): string {
  if (!agent) return '—';
  return AGENT_LABELS[agent] ?? agent;
}

export function stateOfAgent(agent: string): StateId | null {
  const m = /^state_agent_(CA|TX|WI)$/.exec(agent);
  return m ? (m[1] as StateId) : null;
}

/** LLM agents can be re-run with another model; the forecast chain is plain code. */
export function isRerunnable(agent: string): boolean {
  return stateOfAgent(agent) !== null || agent === 'supervisor';
}

export type AgentGroup = 'chain' | 'states' | 'supervisor' | 'other';

export function agentGroup(agent: string): AgentGroup {
  if (agent === 'forecast_chain' || agent === 'forecast_pipeline' || agent === 'timestral') return 'chain';
  if (stateOfAgent(agent)) return 'states';
  if (agent === 'supervisor') return 'supervisor';
  return 'other';
}

export const GROUP_LABELS: Record<AgentGroup, string> = {
  chain: 'Chaîne de prévision (code)',
  states: 'Agents d’État (en parallèle)',
  supervisor: 'Superviseur',
  other: 'Autres',
};

const GROUP_HEX: Record<Exclude<AgentGroup, 'states'>, string> = {
  chain: '#64748b',
  supervisor: '#7c3aed',
  other: '#94a3b8',
};

/** Consistent color per agent: state colors for state agents, slate for code, violet for supervisor. */
export function agentColor(agent: string | null | undefined): string {
  if (!agent) return GROUP_HEX.other;
  if (agent === 'timestral') return '#0ea5e9';
  const st = stateOfAgent(agent);
  if (st) return STATE_COLORS[st].hex;
  const g = agentGroup(agent);
  return g === 'states' ? GROUP_HEX.other : GROUP_HEX[g];
}

/** "SELECT ... — 150 séries" -> { query, note } when the summary carries a SQL query. */
export function splitSql(summary: string): { query: string; note: string } | null {
  if (!/^\s*(SELECT|WITH)\b/i.test(summary)) return null;
  const idx = summary.lastIndexOf(' — ');
  if (idx === -1) return { query: summary.trim(), note: '' };
  return { query: summary.slice(0, idx).trim(), note: summary.slice(idx + 3).trim() };
}

export function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
