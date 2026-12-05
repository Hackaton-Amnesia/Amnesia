// Colored pill per agent kind, consistent with the agent console / timeline colors
// (state agents in their state color, supervisor violet, forecast chain slate, Timestral sky).

import { BotIcon, CpuIcon, CrownIcon, LayersIcon, UserIcon } from 'lucide-react';

import { agentColor } from '@/components/agents/format';
import { AGENT_LABELS, deptLabel, isDeptId } from '@/lib/constants';
import { cn } from '@/lib/utils';

export type AgentKind = 'state' | 'supervisor' | 'dept' | 'chain' | 'human' | 'other';

const DEPT_AGENT = /^(?:dept_agent|rayon_agent|agent_rayon|dept)_(.+)$/;
const STATE_AGENT = /^state_agent_([A-Z]{2})$/;

export function agentKind(agent: string): AgentKind {
  if (STATE_AGENT.test(agent)) return 'state';
  if (agent === 'supervisor') return 'supervisor';
  if (DEPT_AGENT.test(agent)) return 'dept';
  if (agent === 'forecast_chain' || agent === 'forecast_pipeline' || agent === 'timestral') return 'chain';
  if (agent === 'human') return 'human';
  return 'other';
}

/** « Agent État TX », « Superviseur », « Agent de rayon Maison 1 »… */
export function agentShortLabel(agent: string): string {
  const st = STATE_AGENT.exec(agent);
  if (st) return `Agent État ${st[1]}`;
  if (agent === 'supervisor') return 'Superviseur';
  const dept = DEPT_AGENT.exec(agent);
  if (dept) return `Agent de rayon ${isDeptId(dept[1]) ? deptLabel(dept[1]) : dept[1]}`;
  if (agent === 'human') return 'Humain';
  return AGENT_LABELS[agent] ?? (agent || 'Agent inconnu');
}

const KIND_ICON = {
  state: BotIcon,
  supervisor: CrownIcon,
  dept: LayersIcon,
  chain: CpuIcon,
  human: UserIcon,
  other: BotIcon,
} as const;

/** Hex color of an agent (dept agents: pink, not in the console palette yet). */
export function agentHex(agent: string): string {
  if (agentKind(agent) === 'dept') return '#db2777';
  if (agentKind(agent) === 'human') return '#0f172a';
  return agentColor(agent);
}

export function AgentBadge({ agent, size = 'sm' }: { agent: string; size?: 'sm' | 'md' }) {
  const hex = agentHex(agent);
  const Icon = KIND_ICON[agentKind(agent)];
  return (
    <span
      title={agent}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full border font-semibold whitespace-nowrap',
        size === 'md' ? 'px-3 py-1 text-base' : 'px-2 py-0.5 text-xs',
      )}
      style={{ color: hex, borderColor: `${hex}66`, backgroundColor: `${hex}1a` }}
    >
      <Icon className={size === 'md' ? 'size-4' : 'size-3.5'} aria-hidden />
      {agentShortLabel(agent)}
    </span>
  );
}
