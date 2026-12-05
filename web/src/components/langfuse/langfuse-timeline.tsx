'use client';

// Gantt of live Langfuse observations from real timestamps: one section per agent (forecast,
// state agents, supervisor, others), rows nested by parent (tool calls / generations indented
// under their agent). Long idle gaps (human approval) are compressed into a hatched band.

import { HandIcon } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';

import { AgentBadge } from '@/components/decision-inspector/agent-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { LangfuseObservationDetail } from './langfuse-trace-tree';
import {
  formatClock,
  formatDuration,
  formatLatency,
  formatLfCost,
  formatTokens,
} from './lf-format';
import { appAgentId, isErrorObservation, type LfObservation } from './model';
import { LangfuseEmpty, TypeLegend, lfAgentHex, typeMeta } from './shared';

// ---------------------------------------------------------------------------
// Scale with compressed gaps
// ---------------------------------------------------------------------------

interface Segment {
  kind: 'active' | 'gap';
  start: number;
  end: number;
  vStart: number;
  vEnd: number;
}

interface Scale {
  t0: number;
  tEnd: number;
  segments: Segment[];
  vTotal: number;
  busyMs: number;
  toPct: (t: number) => number;
}

function buildScale(intervals: { start: number; end: number }[]): Scale | null {
  if (!intervals.length) return null;
  const merged: { start: number; end: number }[] = [];
  for (const iv of [...intervals].sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else merged.push({ ...iv });
  }
  const busyMs = merged.reduce((a, iv) => a + (iv.end - iv.start), 0);
  const gapThreshold = Math.max(5000, busyMs * 0.2);
  const compressed = Math.max(busyMs * 0.1, 1);
  const segments: Segment[] = [];
  let v = 0;
  merged.forEach((iv, i) => {
    if (i > 0) {
      const prevEnd = merged[i - 1].end;
      const gap = iv.start - prevEnd;
      const isGap = gap > gapThreshold;
      const len = isGap ? compressed : gap;
      segments.push({
        kind: isGap ? 'gap' : 'active',
        start: prevEnd,
        end: iv.start,
        vStart: v,
        vEnd: v + len,
      });
      v += len;
    }
    const len = Math.max(iv.end - iv.start, 1);
    segments.push({ kind: 'active', start: iv.start, end: iv.end, vStart: v, vEnd: v + len });
    v += len;
  });
  const vTotal = Math.max(v, 1);
  const t0 = merged[0].start;
  const tEnd = merged[merged.length - 1].end;
  const toPct = (t: number) => {
    if (t <= t0) return 0;
    if (t >= tEnd) return 100;
    const seg = segments.find((s) => t >= s.start && t <= s.end) ?? segments[segments.length - 1];
    const span = seg.end - seg.start || 1;
    return ((seg.vStart + ((t - seg.start) / span) * (seg.vEnd - seg.vStart)) / vTotal) * 100;
  };
  return { t0, tEnd, segments, vTotal, busyMs, toPct };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

interface Row {
  o: LfObservation;
  depth: number;
  start: number;
  end: number;
}

interface Section {
  agent: string | null;
  rows: Row[];
}

function sectionRank(agent: string | null): number {
  if (!agent) return 9;
  if (agent === 'forecast' || agent === 'forecast_chain') return 0;
  if (/^state(_agent)?_/.test(agent)) return 1;
  if (agent === 'supervisor') return 2;
  return 3;
}

function buildSections(observations: LfObservation[]): Section[] {
  const ids = new Set(observations.map((o) => o.id));
  const kids = new Map<string, LfObservation[]>();
  const roots: LfObservation[] = [];
  for (const o of observations) {
    const p = o.parentObservationId;
    if (p && ids.has(p) && p !== o.id) kids.set(p, [...(kids.get(p) ?? []), o]);
    else roots.push(o);
  }
  const byStart = (a: LfObservation, b: LfObservation) => a.startTime.localeCompare(b.startTime);
  const ordered: { o: LfObservation; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (o: LfObservation, depth: number) => {
    if (seen.has(o.id)) return;
    seen.add(o.id);
    ordered.push({ o, depth });
    for (const k of (kids.get(o.id) ?? []).sort(byStart)) walk(k, depth + 1);
  };
  for (const r of roots.sort(byStart)) walk(r, 0);
  for (const o of observations) walk(o, 0);

  const sections = new Map<string, Section>();
  // Depth is relative to the first row of the agent's section.
  const baseDepth = new Map<string, number>();
  for (const { o, depth } of ordered) {
    const key = o.agent ?? '';
    const start = new Date(o.startTime).getTime();
    if (!Number.isFinite(start)) continue;
    const end = o.endTime ? new Date(o.endTime).getTime() : start;
    if (!sections.has(key)) {
      sections.set(key, { agent: o.agent, rows: [] });
      baseDepth.set(key, depth);
    }
    sections
      .get(key)!
      .rows.push({
        o,
        depth: Math.max(depth - (baseDepth.get(key) ?? 0), 0),
        start,
        end: Math.max(end, start),
      });
  }
  return [...sections.values()].sort(
    (a, b) =>
      sectionRank(a.agent) - sectionRank(b.agent) ||
      (a.rows[0]?.start ?? 0) - (b.rows[0]?.start ?? 0),
  );
}

const NICE_STEPS = [
  100, 250, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000,
];

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function LangfuseTimeline({
  observations,
  className,
}: {
  observations: LfObservation[];
  className?: string;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = observations.find((o) => o.id === selectedId) ?? null;

  const { sections, scale, ticks } = useMemo(() => {
    const secs = buildSections(observations);
    const sc = buildScale(secs.flatMap((s) => s.rows.map((r) => ({ start: r.start, end: r.end }))));
    const tks: { t: number; pct: number }[] = [];
    if (sc) {
      const step = NICE_STEPS.find((s) => s >= sc.busyMs / 8) ?? NICE_STEPS[NICE_STEPS.length - 1];
      let lastPct = -100;
      for (const seg of sc.segments) {
        if (seg.kind !== 'active') continue;
        const cands = [seg.start];
        for (let t = Math.ceil((seg.start - sc.t0) / step) * step + sc.t0; t <= seg.end; t += step)
          cands.push(t);
        for (const t of cands) {
          const pct = sc.toPct(t);
          if (pct - lastPct < 7) continue;
          tks.push({ t, pct });
          lastPct = pct;
        }
      }
    }
    return { sections: secs, scale: sc, ticks: tks };
  }, [observations]);

  if (!observations.length || !scale) return <LangfuseEmpty className={className} />;
  const gaps = scale.segments.filter((s) => s.kind === 'gap');

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TypeLegend />
        <span className="text-xs text-muted-foreground tabular-nums">
          De {formatClock(new Date(scale.t0).toISOString())} à{' '}
          {formatClock(new Date(scale.tEnd).toISOString())}, durée{' '}
          <span className="text-foreground">{formatDuration(scale.tEnd - scale.t0)}</span>
          {gaps.length ? `, dont calcul ${formatDuration(scale.busyMs)}` : ''}
        </span>
      </div>
      <div className="overflow-x-auto">
        <div className="min-w-[760px]">
          <div className="grid grid-cols-[240px_1fr] gap-3">
            <div />
            <div className="relative h-6 border-b text-[11px] text-muted-foreground">
              {ticks.map((tk) => (
                <span
                  key={tk.t}
                  className="absolute bottom-1 -translate-x-1/2 whitespace-nowrap tabular-nums first:translate-x-0"
                  style={{ left: `${tk.pct}%` }}
                >
                  {tk.t === scale.t0 ? '0 s' : `+${formatDuration(tk.t - scale.t0)}`}
                </span>
              ))}
            </div>
          </div>
          <div className="relative">
            <div className="pointer-events-none absolute inset-y-0 right-0 left-[252px]">
              {ticks.map((tk) => (
                <div
                  key={tk.t}
                  className="absolute inset-y-0 border-l border-dashed border-border/70"
                  style={{ left: `${tk.pct}%` }}
                />
              ))}
              {gaps.map((g) => (
                <div
                  key={g.start}
                  className="absolute inset-y-0 flex flex-col items-center justify-center gap-1 border-x border-dashed border-primary/40 bg-[repeating-linear-gradient(135deg,transparent_0_6px,color-mix(in_oklab,var(--primary)_10%,transparent)_6px_12px)] px-1 text-center text-[10px] leading-tight font-medium text-primary"
                  style={{
                    left: `${(g.vStart / scale.vTotal) * 100}%`,
                    width: `${((g.vEnd - g.vStart) / scale.vTotal) * 100}%`,
                  }}
                >
                  <HandIcon className="size-3.5" />
                  <span>Pause</span>
                  <span className="text-muted-foreground tabular-nums">
                    {formatDuration(g.end - g.start)}
                  </span>
                </div>
              ))}
            </div>
            {sections.map((sec) => {
              const id = appAgentId(sec.agent);
              return (
                <Fragment key={sec.agent ?? '__none'}>
                  <div className="grid grid-cols-[240px_1fr] gap-3 pt-3 pb-1">
                    <div className="flex items-center gap-2">
                      {id ? (
                        <AgentBadge agent={id} />
                      ) : (
                        <span className="text-xs font-medium text-muted-foreground">
                          Hors agent
                        </span>
                      )}
                      <span className="text-[11px] text-muted-foreground">
                        {sec.rows.length} obs.
                      </span>
                    </div>
                    <div />
                  </div>
                  {sec.rows.map((row) => (
                    <TimelineRow
                      key={row.o.id}
                      row={row}
                      scale={scale}
                      selected={row.o.id === selectedId}
                      onSelect={() => setSelectedId(row.o.id === selectedId ? null : row.o.id)}
                    />
                  ))}
                </Fragment>
              );
            })}
          </div>
        </div>
      </div>
      {selected && (
        <div className="rounded-lg border p-4">
          <LangfuseObservationDetail observation={selected} onClose={() => setSelectedId(null)} />
        </div>
      )}
    </div>
  );
}

function barLabel(o: LfObservation): string {
  const parts = [formatLatency(o.latencyMs)];
  if (o.inputTokens || o.outputTokens)
    parts.push(`${formatTokens(o.inputTokens, o.outputTokens)} jetons`);
  if (o.totalCost) parts.push(formatLfCost(o.totalCost));
  return parts.join(', ');
}

function TimelineRow({
  row,
  scale,
  selected,
  onSelect,
}: {
  row: Row;
  scale: Scale;
  selected: boolean;
  onSelect: () => void;
}) {
  const { o } = row;
  const meta = typeMeta(o);
  const left = scale.toPct(row.start);
  const right = scale.toPct(row.end);
  const width = Math.max(right - left, 0.5);
  const isError = isErrorObservation(o);
  const color = isError
    ? 'var(--destructive)'
    : o.type === 'AGENT'
      ? lfAgentHex(o.agent)
      : meta.hex;
  const label = barLabel(o);
  const placement = right < 66 ? 'after' : left > 34 ? 'before' : 'inside';
  return (
    <div className="grid grid-cols-[240px_1fr] items-center gap-3 py-0.5">
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          'flex min-w-0 items-center gap-1.5 rounded px-1 text-left hover:bg-muted/60',
          selected && 'bg-muted',
        )}
        style={{ paddingLeft: 4 + row.depth * 14 }}
      >
        <span
          className={cn('flex size-4 shrink-0 items-center justify-center rounded', meta.className)}
        >
          <meta.icon className="size-2.5" />
        </span>
        <span
          className={cn(
            'truncate text-xs',
            o.type === 'AGENT' && 'font-semibold',
            isError && 'text-red-600',
          )}
          title={o.name}
        >
          {o.name}
        </span>
        {o.model && (
          <span className="truncate font-mono text-[10px] text-muted-foreground">{o.model}</span>
        )}
      </button>
      <div className="relative h-6">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onSelect}
              className={cn(
                'absolute inset-y-1 rounded-[4px] shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring',
                selected && 'ring-2 ring-primary ring-offset-1',
                o.type !== 'AGENT' && 'opacity-85',
              )}
              style={{ left: `${left}%`, width: `${width}%`, minWidth: 3, backgroundColor: color }}
              aria-label={`${o.name} — ${label}`}
            >
              {placement === 'inside' && (
                <span className="block truncate px-2 text-left text-[10px] font-medium text-white tabular-nums">
                  {label}
                </span>
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs">
            <div className="flex flex-col gap-0.5 text-xs">
              <span className="font-semibold">{o.name}</span>
              <span>
                {meta.label}
                {o.agent ? `, ${o.agent}` : ''}
              </span>
              <span className="tabular-nums">
                {formatClock(o.startTime)}, {label}
              </span>
              {o.statusMessage && <span>{o.statusMessage}</span>}
            </div>
          </TooltipContent>
        </Tooltip>
        {placement !== 'inside' && (
          <span
            className={cn(
              'pointer-events-none absolute top-1/2 -translate-y-1/2 px-1.5 text-[10px] whitespace-nowrap text-muted-foreground tabular-nums',
              placement === 'before' && '-translate-x-full',
            )}
            style={{ left: placement === 'after' ? `${right}%` : `${left}%` }}
          >
            {label}
          </span>
        )}
      </div>
    </div>
  );
}
