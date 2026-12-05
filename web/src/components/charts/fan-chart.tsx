'use client';

// Fan chart (courbe en éventail): history, median forecast, q10–q90 band, backtest window
// (actual vs predicted over the 28 days hidden from the model) and the "aujourd'hui" line.

import { useMemo, type ReactNode } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts';

import { formatQty } from '@/components/shared/qty-range';
import type { ForecastResponse } from '@/lib/types';
import { cn } from '@/lib/utils';
import { withItemNames } from '@/lib/item-names';

export const FAN_COLORS = {
  history: 'var(--muted-foreground)',
  median: 'var(--chart-1)', // tout ce qui vient de Timestral est à l'orange de marque
  band: 'var(--chart-1)',
  actual: 'var(--foreground)',
  predicted: 'var(--chart-1)',
  backtestZone: 'var(--muted-foreground)',
} as const;

const dayFmt = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const fullFmt = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'short',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

function parseDay(ts: string): Date {
  return new Date(ts.length <= 10 ? `${ts}T00:00:00Z` : ts);
}
export function formatDay(ts: string): string {
  return dayFmt.format(parseDay(ts));
}
export function formatDayLong(ts: string): string {
  return fullFmt.format(parseDay(ts));
}

interface FanRow {
  ts: string;
  history: number | null;
  median: number | null;
  q10: number | null;
  q90: number | null;
  band: [number, number] | null;
  bt_actual: number | null;
  bt_predicted: number | null;
}

export interface FanChartModel {
  rows: FanRow[];
  asOf: string | null;
  backtestStart: string | null;
  backtestEnd: string | null;
}

/** Turns the API response into chart rows. `as_of` = last date carrying history. */
export function toFanRows(data: ForecastResponse): FanChartModel {
  const bt = new Map<string, { a: number; p: number }>();
  data.backtest.ts.forEach((t, i) =>
    bt.set(t, { a: data.backtest.actual[i], p: data.backtest.predicted[i] }),
  );
  let asOf: string | null = null;
  const rows: FanRow[] = data.ts.map((ts, i) => {
    const history = data.history[i] ?? null;
    if (history !== null) asOf = ts;
    const q10 = data.q10[i] ?? null;
    const q90 = data.q90[i] ?? null;
    const b = bt.get(ts);
    return {
      ts,
      history,
      median: data.median[i] ?? null,
      q10,
      q90,
      band: q10 !== null && q90 !== null ? [q10, q90] : null,
      bt_actual: b ? b.a : null,
      bt_predicted: b ? b.p : null,
    };
  });
  return {
    rows,
    asOf,
    backtestStart: data.backtest.ts[0] ?? null,
    backtestEnd: data.backtest.ts[data.backtest.ts.length - 1] ?? null,
  };
}

const LEGEND: { label: string; swatch: ReactNode }[] = [
  {
    label: 'Ventes observées',
    swatch: <span className="inline-block h-0.5 w-6" style={{ background: FAN_COLORS.history }} />,
  },
  {
    label: 'Prévision médiane',
    swatch: (
      <span className="inline-block h-1 w-6 rounded" style={{ background: FAN_COLORS.median }} />
    ),
  },
  {
    label: 'Fourchette q10–q90',
    swatch: (
      <span
        className="inline-block h-3 w-6 rounded-sm"
        style={{ background: FAN_COLORS.band, opacity: 0.2 }}
      />
    ),
  },
  {
    label: 'Backtest : réel',
    swatch: (
      <span className="inline-block h-1 w-6 rounded" style={{ background: FAN_COLORS.actual }} />
    ),
  },
  {
    label: 'Backtest : prédit',
    swatch: (
      <span
        className="inline-block w-6 border-t-[3px] border-dashed"
        style={{ borderColor: FAN_COLORS.predicted }}
      />
    ),
  },
  {
    label: 'Zone de backtest (28 j cachés au modèle)',
    swatch: (
      <span
        className="inline-block h-3 w-6 rounded-sm"
        style={{ background: FAN_COLORS.backtestZone, opacity: 0.15 }}
      />
    ),
  },
];

export function FanChartLegend({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground',
        className,
      )}
    >
      {LEGEND.map((l) => (
        <span key={l.label} className="inline-flex items-center gap-1.5">
          {l.swatch}
          {l.label}
        </span>
      ))}
    </div>
  );
}

function FanTooltip({ active, payload }: TooltipContentProps) {
  const row = payload?.[0]?.payload as FanRow | undefined;
  if (!active || !row) return null;
  const lines: { label: string; value: string; color: string }[] = [];
  if (row.history !== null)
    lines.push({
      label: 'Ventes observées',
      value: formatQty(row.history),
      color: FAN_COLORS.history,
    });
  if (row.bt_predicted !== null)
    lines.push({
      label: 'Backtest : prédit',
      value: formatQty(row.bt_predicted),
      color: FAN_COLORS.predicted,
    });
  if (row.median !== null && row.history === null)
    lines.push({ label: 'Médiane', value: formatQty(row.median), color: FAN_COLORS.median });
  if (row.q10 !== null && row.q90 !== null && row.history === null)
    lines.push({
      label: 'q10 – q90',
      value: `${formatQty(row.q10)} – ${formatQty(row.q90)}`,
      color: FAN_COLORS.band,
    });
  return (
    <div className="num min-w-48 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
      <div className="mb-1 font-medium capitalize">{formatDayLong(row.ts)}</div>
      {lines.map((l) => (
        <div key={l.label} className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="inline-block size-2.5 rounded-full" style={{ background: l.color }} />
            {l.label}
          </span>
          <span className="font-semibold">{l.value}</span>
        </div>
      ))}
    </div>
  );
}

export interface FanChartProps {
  data: ForecastResponse;
  height?: number;
  title?: string;
  /** Hides the HTML legend (default shown). */
  hideLegend?: boolean;
  className?: string;
}

export function FanChart({
  data,
  height = 380,
  title,
  hideLegend = false,
  className,
}: FanChartProps) {
  const model = useMemo(() => toFanRows(data), [data]);
  const { rows, asOf, backtestStart, backtestEnd } = model;

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {title && <h3 className="text-lg font-semibold">{withItemNames(title)}</h3>}
      {!hideLegend && <FanChartLegend />}
      <div style={{ height }} className="w-full">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 640, height }}>
          <ComposedChart data={rows} margin={{ top: 28, right: 16, bottom: 4, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="ts"
              tickFormatter={formatDay}
              minTickGap={36}
              tick={{ fontSize: 13, fill: 'var(--muted-foreground)' }}
              tickLine={false}
              axisLine={{ stroke: 'var(--border)' }}
            />
            <YAxis
              width={52}
              tickFormatter={(v: number) => formatQty(v)}
              tick={{ fontSize: 13, fill: 'var(--muted-foreground)' }}
              tickLine={false}
              axisLine={false}
            />
            {backtestStart && backtestEnd && (
              <ReferenceArea
                x1={backtestStart}
                x2={backtestEnd}
                fill={FAN_COLORS.backtestZone}
                fillOpacity={0.12}
                strokeOpacity={0}
                label={{
                  value: 'Backtest',
                  position: 'insideTop',
                  fontSize: 13,
                  fill: 'var(--muted-foreground)',
                }}
              />
            )}
            <Area
              dataKey="band"
              name="Fourchette q10–q90"
              stroke="none"
              fill={FAN_COLORS.band}
              fillOpacity={0.2}
              isAnimationActive={false}
              connectNulls={false}
              activeDot={false}
            />
            <Line
              dataKey="history"
              name="Ventes observées"
              stroke={FAN_COLORS.history}
              strokeWidth={1.5}
              dot={false}
              isAnimationActive={false}
            />
            <Line
              dataKey="bt_actual"
              name="Backtest : réel"
              stroke={FAN_COLORS.actual}
              strokeWidth={2.5}
              dot={false}
              isAnimationActive={false}
            />
            <Line
              dataKey="bt_predicted"
              name="Backtest : prédit"
              stroke={FAN_COLORS.predicted}
              strokeWidth={2.5}
              strokeDasharray="6 4"
              dot={false}
              isAnimationActive={false}
            />
            <Line
              dataKey="median"
              name="Prévision médiane"
              stroke={FAN_COLORS.median}
              strokeWidth={3}
              dot={false}
              isAnimationActive={false}
            />
            {asOf && (
              <ReferenceLine
                x={asOf}
                stroke="var(--foreground)"
                strokeDasharray="4 4"
                label={{
                  value: `aujourd’hui (${formatDay(asOf)})`,
                  position: 'top',
                  fontSize: 13,
                  fontWeight: 600,
                  fill: 'var(--foreground)',
                }}
              />
            )}
            <Tooltip content={FanTooltip} cursor={{ stroke: 'var(--border)' }} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
