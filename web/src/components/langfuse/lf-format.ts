// Formatting helpers specific to Langfuse data (reuses the console's French formatters).

import { formatCost, formatDuration } from '@/components/agents/format';

export { formatClock, formatCost, formatDuration, formatInt, formatTokens } from '@/components/agents/format';

/** Cost with more precision for tiny LLM costs; "—" when Langfuse has no price. */
export function formatLfCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined) return '—';
  if (usd > 0 && usd < 0.001) return `${usd.toLocaleString('fr-FR', { maximumSignificantDigits: 2 })} $`;
  return formatCost(usd);
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms > 0 && ms < 1) return '< 1 ms';
  return formatDuration(ms);
}

/** "il y a 12 s" style relative age. */
export function formatAge(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `il y a ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  return `il y a ${Math.round(m / 60)} h`;
}

export function shortId(id: string): string {
  return id.length > 10 ? `${id.slice(0, 8)}…` : id;
}
