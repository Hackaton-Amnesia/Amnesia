'use client';

// Horizontal bar chart of Langfuse metrics by name / type / model: one measure at a time
// (cost, tokens or p95 latency, switched with a toggle; never two scales on one chart).
// Agent rows wear their agent color, everything else a neutral slate.

import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from 'recharts';

import { EmptyState } from '@/components/shared/states';
import { ChartContainer, ChartTooltip, type ChartConfig } from '@/components/ui/chart';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

import { formatInt, formatLatency, formatLfCost } from './lf-format';
import type { LfMetricRow, LfMetricsResponse } from './model';
import { lfAgentHex } from './shared';

export type CostMeasure = 'cost' | 'tokens' | 'p95';

const MEASURES: Record<CostMeasure, { label: string; get: (r: LfMetricRow) => number; fmt: (v: number) => string }> = {
  cost: { label: 'Coût ($)', get: (r) => r.totalCost, fmt: (v) => formatLfCost(v) },
  tokens: { label: 'Tokens', get: (r) => r.totalTokens || r.inputTokens + r.outputTokens, fmt: (v) => formatInt(v) },
  p95: { label: 'Latence p95', get: (r) => r.p95LatencyMs ?? 0, fmt: (v) => formatLatency(v) },
};

const NEUTRAL = '#64748b';

function isAgentKey(key: string | null, agents?: string[]): boolean {
  if (!key) return false;
  if (agents?.includes(key)) return true;
  return /^(state(_agent)?_[A-Z]{2}|supervisor|forecast)$/.test(key);
}

export function LangfuseCostChart({
  metrics,
  agents,
  defaultMeasure,
  className,
}: {
  metrics: LfMetricsResponse | LfMetricRow[];
  /** Agent names (to color their bars with the agent palette). */
  agents?: string[];
  defaultMeasure?: CostMeasure;
  className?: string;
}) {
  const rows = useMemo(() => (Array.isArray(metrics) ? metrics : metrics.rows), [metrics]);
  const auto: CostMeasure = rows.some((r) => r.totalCost > 0)
    ? 'cost'
    : rows.some((r) => MEASURES.tokens.get(r) > 0)
      ? 'tokens'
      : 'p95';
  const [picked, setPicked] = useState<CostMeasure | null>(defaultMeasure ?? null);
  const measure = picked ?? auto;
  const m = MEASURES[measure];

  const data = useMemo(
    () =>
      rows
        .map((r) => ({
          key: r.key ?? '(aucun)',
          value: m.get(r),
          count: r.count,
          color: isAgentKey(r.key, agents) ? lfAgentHex(r.key) : NEUTRAL,
          row: r,
        }))
        .filter((d) => d.value > 0)
        .sort((a, b) => b.value - a.value)
        .slice(0, 15),
    [rows, m, agents],
  );

  const config: ChartConfig = { value: { label: m.label, color: NEUTRAL } };
  const noCost = measure === 'cost' && !rows.some((r) => r.totalCost > 0);

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={measure}
          onValueChange={(v) => v && setPicked(v as CostMeasure)}
        >
          <ToggleGroupItem value="cost">Coût</ToggleGroupItem>
          <ToggleGroupItem value="tokens">Tokens</ToggleGroupItem>
          <ToggleGroupItem value="p95">Latence p95</ToggleGroupItem>
        </ToggleGroup>
        {rows.length > data.length && data.length > 0 && (
          <span className="text-xs text-muted-foreground">
            {data.length} sur {rows.length} lignes (valeurs nulles masquées)
          </span>
        )}
      </div>
      {!data.length ? (
        <EmptyState
          title={noCost ? 'Coût non renseigné par Langfuse' : 'Aucune valeur'}
          description={
            noCost
              ? 'Langfuse n’a pas de prix pour ces modèles (coût = 0) : affichez les tokens ou la latence.'
              : 'Aucune observation ne porte cette mesure.'
          }
        />
      ) : (
        <ChartContainer config={config} className="aspect-auto w-full" style={{ height: Math.max(160, data.length * 34 + 40) }}>
          <BarChart data={data} layout="vertical" margin={{ left: 8, right: 56, top: 4, bottom: 4 }} barCategoryGap={6}>
            <CartesianGrid horizontal={false} strokeDasharray="3 3" />
            <XAxis type="number" tickFormatter={(v: number) => m.fmt(v)} tickLine={false} axisLine={false} fontSize={11} />
            <YAxis type="category" dataKey="key" width={150} tickLine={false} axisLine={false} fontSize={11} />
            <ChartTooltip
              cursor={{ fillOpacity: 0.06 }}
              content={({ active, payload }) => {
                const d = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                if (!d) return null;
                return (
                  <div className="rounded-md border bg-background px-2.5 py-1.5 text-xs shadow-md">
                    <div className="mb-1 flex items-center gap-1.5 font-medium">
                      <span className="size-2 rounded-sm" style={{ background: d.color }} />
                      {d.key}
                    </div>
                    <div className="grid grid-cols-[auto_auto] gap-x-3 tabular-nums">
                      <span className="text-muted-foreground">Appels</span>
                      <span className="text-right">{formatInt(d.row.count)}</span>
                      <span className="text-muted-foreground">Coût</span>
                      <span className="text-right">{formatLfCost(d.row.totalCost)}</span>
                      <span className="text-muted-foreground">Tokens in → out</span>
                      <span className="text-right">
                        {formatInt(d.row.inputTokens)} → {formatInt(d.row.outputTokens)}
                      </span>
                      <span className="text-muted-foreground">Latence p95</span>
                      <span className="text-right">{formatLatency(d.row.p95LatencyMs)}</span>
                      <span className="text-muted-foreground">Latence moy.</span>
                      <span className="text-right">{formatLatency(d.row.avgLatencyMs)}</span>
                    </div>
                  </div>
                );
              }}
            />
            <Bar
              dataKey="value"
              radius={[0, 4, 4, 0]}
              label={{ position: 'right', fontSize: 11, formatter: (v: unknown) => m.fmt(Number(v)), fill: 'var(--color-muted-foreground)' }}
            >
              {data.map((d) => (
                <Cell key={d.key} fill={d.color} />
              ))}
            </Bar>
          </BarChart>
        </ChartContainer>
      )}
    </div>
  );
}
