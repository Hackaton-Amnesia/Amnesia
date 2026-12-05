'use client';

// Gantt-like "frise" of a run: one row per step (forecast chain, state agents in parallel,
// supervisor), time on the x axis. Long idle gaps (human approval stops) are compressed into a
// hatched band so the active work stays readable. Also exports CostSummary (cost per agent +
// Langfuse link).

import {
  ChevronDownIcon,
  ChevronRightIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  HandIcon,
} from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';

import {
  GROUP_LABELS,
  agentColor,
  agentGroup,
  agentLabel,
  formatClock,
  formatCost,
  formatDuration,
  formatInt,
  formatTokens,
  splitSql,
  type AgentGroup,
} from '@/components/agents/format';
import { EmptyState } from '@/components/shared/states';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Run, TimelineStep } from '@/lib/types';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Time scale with compressed gaps
// ---------------------------------------------------------------------------

interface Segment {
  kind: 'active' | 'gap';
  start: number; // real ms (absolute)
  end: number;
  vStart: number; // visual units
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

interface Interval {
  start: number;
  end: number;
}

function buildScale(intervals: Interval[]): Scale | null {
  if (!intervals.length) return null;
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const iv of sorted) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else merged.push({ ...iv });
  }
  const busyMs = merged.reduce((a, iv) => a + (iv.end - iv.start), 0);
  const gapThreshold = Math.max(5000, busyMs * 0.2);
  const compressedWidth = Math.max(busyMs * 0.1, 1);

  const segments: Segment[] = [];
  let v = 0;
  merged.forEach((iv, i) => {
    if (i > 0) {
      const prevEnd = merged[i - 1].end;
      const gap = iv.start - prevEnd;
      const vLen = gap > gapThreshold ? compressedWidth : gap;
      segments.push({
        kind: gap > gapThreshold ? 'gap' : 'active',
        start: prevEnd,
        end: iv.start,
        vStart: v,
        vEnd: v + vLen,
      });
      v += vLen;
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
    const vt = seg.vStart + ((t - seg.start) / span) * (seg.vEnd - seg.vStart);
    return (vt / vTotal) * 100;
  };

  return { t0, tEnd, segments, vTotal, busyMs, toPct };
}

const NICE_STEPS = [
  500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000,
];

function buildTicks(scale: Scale): { t: number; pct: number }[] {
  const target = scale.busyMs / 8;
  const step = NICE_STEPS.find((s) => s >= target) ?? NICE_STEPS[NICE_STEPS.length - 1];
  const ticks: { t: number; pct: number }[] = [];
  let lastPct = -100;
  for (const seg of scale.segments) {
    if (seg.kind !== 'active') continue;
    const first = Math.ceil((seg.start - scale.t0) / step) * step + scale.t0;
    const candidates = [seg.start];
    for (let t = first; t <= seg.end; t += step) candidates.push(t);
    for (const t of candidates) {
      const pct = scale.toPct(t);
      if (pct - lastPct < 6) continue;
      ticks.push({ t, pct });
      lastPct = pct;
    }
  }
  return ticks;
}

// ---------------------------------------------------------------------------
// AgentTimeline
// ---------------------------------------------------------------------------

/** A call still running (not yet in run.timeline): drawn as a pulsing bar. */
export interface RunningStep {
  agent: string;
  step: string;
  started_at: string;
  duration_ms: number;
}

interface Row {
  key: string;
  agent: string;
  step: string;
  group: AgentGroup;
  start: number;
  end: number;
  running: boolean;
  data?: TimelineStep;
}

const GROUP_ORDER: AgentGroup[] = ['chain', 'states', 'supervisor', 'other'];
const MIN_RUNNING_MS = 800;

export function AgentTimeline({
  steps,
  running = [],
  className,
}: {
  steps: TimelineStep[];
  running?: RunningStep[];
  className?: string;
}) {
  const [openSql, setOpenSql] = useState<Record<string, boolean>>({});

  const { rows, scale, ticks, totals } = useMemo(() => {
    const done = new Set(steps.map((s) => `${s.agent}|${s.step}`));
    const all: Row[] = [
      ...steps.map((s) => {
        const start = new Date(s.started_at).getTime();
        return {
          key: `${s.agent}|${s.step}`,
          agent: s.agent,
          step: s.step,
          group: agentGroup(s.agent),
          start,
          end: start + Math.max(s.duration_ms, 0),
          running: false,
          data: s,
        };
      }),
      ...running
        .filter((r) => !done.has(`${r.agent}|${r.step}`))
        .map((r) => {
          const start = new Date(r.started_at).getTime();
          return {
            key: `${r.agent}|${r.step}|running`,
            agent: r.agent,
            step: r.step,
            group: agentGroup(r.agent),
            start,
            end: start + Math.max(r.duration_ms, MIN_RUNNING_MS),
            running: true,
          };
        }),
    ].filter((r) => Number.isFinite(r.start));
    all.sort(
      (a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.start - b.start,
    );
    const sc = buildScale(all.map((r) => ({ start: r.start, end: r.end })));
    return {
      rows: all,
      scale: sc,
      ticks: sc ? buildTicks(sc) : [],
      totals: {
        cost: steps.reduce((a, s) => a + s.cost_usd, 0),
        tin: steps.reduce((a, s) => a + s.tokens_in, 0),
        tout: steps.reduce((a, s) => a + s.tokens_out, 0),
      },
    };
  }, [steps, running]);

  if (!rows.length || !scale) {
    return (
      <EmptyState
        className={className}
        title="Aucune étape pour l’instant"
        description="La frise se remplit dès que la chaîne de prévision a terminé sa première étape."
      />
    );
  }

  const gaps = scale.segments.filter((s) => s.kind === 'gap');

  return (
    <div className={cn('flex flex-col gap-4', className)}>
      {/* Totals */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Total label="Durée totale" value={formatDuration(scale.tEnd - scale.t0)} />
        <Total
          label="Temps de calcul"
          value={formatDuration(scale.busyMs)}
          hint={
            gaps.length
              ? `hors ${gaps.length} arrêt${gaps.length > 1 ? 's' : ''} humain${gaps.length > 1 ? 's' : ''}`
              : undefined
          }
        />
        <Total label="Tokens (entrée → sortie)" value={formatTokens(totals.tin, totals.tout)} />
        <Total label="Coût LLM total" value={formatCost(totals.cost)} />
      </div>

      <div className="overflow-x-auto">
        <div className="min-w-[760px]">
          {/* Axis */}
          <div className="grid grid-cols-[220px_1fr] gap-3">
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
            {/* Grid lines + gap bands (behind rows) */}
            <div className="pointer-events-none absolute inset-y-0 right-0 left-[232px]">
              {ticks.map((tk) => (
                <div
                  key={tk.t}
                  className="absolute inset-y-0 border-l border-dashed border-border/70"
                  style={{ left: `${tk.pct}%` }}
                />
              ))}
              {gaps.map((g) => {
                const left = (g.vStart / scale.vTotal) * 100;
                const width = ((g.vEnd - g.vStart) / scale.vTotal) * 100;
                return (
                  <div
                    key={g.start}
                    className="absolute inset-y-0 flex flex-col items-center justify-center gap-1 border-x border-dashed border-primary/40 bg-[repeating-linear-gradient(135deg,transparent_0_6px,color-mix(in_oklab,var(--primary)_10%,transparent)_6px_12px)] px-1 text-center text-[10px] leading-tight font-medium text-primary"
                    style={{ left: `${left}%`, width: `${width}%` }}
                  >
                    <HandIcon className="size-3.5" />
                    <span>Arrêt humain</span>
                    <span className="tabular-nums text-muted-foreground">
                      {formatDuration(g.end - g.start)}
                    </span>
                  </div>
                );
              })}
            </div>

            {rows.map((row, i) => {
              const showGroup = i === 0 || rows[i - 1].group !== row.group;
              const sql = row.data ? splitSql(row.data.summary) : null;
              const sqlOpen = sql ? (openSql[row.key] ?? true) : false;
              return (
                <Fragment key={row.key}>
                  {showGroup && (
                    <div className="grid grid-cols-[220px_1fr] gap-3 pt-3 pb-1">
                      <div className="text-xs font-medium text-muted-foreground">
                        {GROUP_LABELS[row.group]}
                      </div>
                      <div />
                    </div>
                  )}
                  <TimelineRow
                    row={row}
                    scale={scale}
                    sql={sql}
                    sqlOpen={sqlOpen}
                    onToggleSql={() => setOpenSql((o) => ({ ...o, [row.key]: !sqlOpen }))}
                  />
                </Fragment>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function Total({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border bg-muted/30 px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** State agents / supervisor: the step name only repeats the agent label. */
function stepIsRedundant(row: Row): boolean {
  return (
    (row.group === 'states' || row.group === 'supervisor') && /^(agent|superviseur)/i.test(row.step)
  );
}

function barLabel(row: Row): string {
  if (row.running) return 'en cours…';
  const s = row.data;
  if (!s) return '';
  const dur = formatDuration(s.duration_ms);
  if (!s.tokens_in && !s.tokens_out) return `${dur} · code, pas de LLM · ${formatCost(s.cost_usd)}`;
  return `${dur} · ${formatTokens(s.tokens_in, s.tokens_out)} tok · ${formatCost(s.cost_usd)}`;
}

function TimelineRow({
  row,
  scale,
  sql,
  sqlOpen,
  onToggleSql,
}: {
  row: Row;
  scale: Scale;
  sql: { query: string; note: string } | null;
  sqlOpen: boolean;
  onToggleSql: () => void;
}) {
  const left = scale.toPct(row.start);
  const right = scale.toPct(row.end);
  const width = Math.max(right - left, 0.6);
  const color = agentColor(row.agent);
  const label = barLabel(row);
  const placement = right < 66 ? 'after' : left > 34 ? 'before' : 'inside';

  return (
    <div className="relative">
      <div className="grid grid-cols-[220px_1fr] items-center gap-3 py-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full" style={{ background: color }} />
            <span className="truncate text-sm font-medium">{agentLabel(row.agent)}</span>
          </div>
          <div className="flex items-center gap-1 pl-3.5">
            {!stepIsRedundant(row) && (
              <span className="truncate text-xs text-muted-foreground">{row.step}</span>
            )}
            {sql && (
              <Button
                variant="ghost"
                size="sm"
                className="h-5 shrink-0 gap-0.5 px-1 text-[11px]"
                onClick={onToggleSql}
                aria-expanded={sqlOpen}
              >
                {sqlOpen ? (
                  <ChevronDownIcon className="size-3" />
                ) : (
                  <ChevronRightIcon className="size-3" />
                )}
                SQL
              </Button>
            )}
          </div>
        </div>

        <div className="relative h-8">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className={cn(
                  'absolute inset-y-1 rounded-md shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  row.running &&
                    'animate-pulse bg-[repeating-linear-gradient(45deg,transparent_0_6px,rgb(255_255_255/0.35)_6px_12px)]',
                )}
                style={{ left: `${left}%`, width: `${width}%`, backgroundColor: color }}
                aria-label={`${agentLabel(row.agent)} — ${row.step} — ${label}`}
              >
                {placement === 'inside' && (
                  <span className="block truncate px-2 text-left text-[11px] font-medium text-white tabular-nums">
                    {label}
                  </span>
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-sm">
              <StepTooltip row={row} />
            </TooltipContent>
          </Tooltip>
          {placement !== 'inside' && (
            <span
              className={cn(
                'pointer-events-none absolute top-1/2 -translate-y-1/2 rounded bg-card/85 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums',
                placement === 'before' && '-translate-x-full pr-1.5',
                placement === 'after' && 'pl-1.5',
              )}
              style={{ left: `${placement === 'after' ? right : left}%` }}
            >
              {label}
            </span>
          )}
        </div>
      </div>

      {sql && sqlOpen && (
        <div className="relative z-10 mb-2 ml-[232px] rounded-md border bg-muted/60 p-2.5">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <DatabaseIcon className="size-3" /> Requête SQL (ClickHouse)
          </div>
          <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
            {sql.query}
          </pre>
          {sql.note && <p className="mt-1.5 text-xs text-muted-foreground">{sql.note}</p>}
        </div>
      )}
    </div>
  );
}

function StepTooltip({ row }: { row: Row }) {
  const s = row.data;
  return (
    <div className="flex flex-col gap-1 py-0.5">
      <div className="font-semibold">
        {agentLabel(row.agent)} · {row.step}
      </div>
      <div className="tabular-nums opacity-80">
        Début {formatClock(new Date(row.start).toISOString())}
        {s ? ` · ${formatDuration(s.duration_ms)}` : ' · en cours'}
      </div>
      {s && (
        <>
          <div className="tabular-nums opacity-80">
            Tokens {formatTokens(s.tokens_in, s.tokens_out)} · {formatCost(s.cost_usd)}
          </div>
          <div className="mt-0.5 break-words">{s.summary}</div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// CostSummary
// ---------------------------------------------------------------------------

export function CostSummary({ run, className }: { run: Run; className?: string }) {
  const perAgent = useMemo(() => {
    const m = new Map<string, { cost: number; tin: number; tout: number; ms: number }>();
    for (const s of run.timeline) {
      const cur = m.get(s.agent) ?? { cost: 0, tin: 0, tout: 0, ms: 0 };
      cur.cost += s.cost_usd;
      cur.tin += s.tokens_in;
      cur.tout += s.tokens_out;
      cur.ms += s.duration_ms;
      m.set(s.agent, cur);
    }
    return [...m.entries()]
      .map(([agent, v]) => ({ agent, ...v }))
      .sort(
        (a, b) =>
          GROUP_ORDER.indexOf(agentGroup(a.agent)) - GROUP_ORDER.indexOf(agentGroup(b.agent)),
      );
  }, [run.timeline]);

  const llmCost = perAgent.reduce((a, r) => a + r.cost, 0);
  const infra = Math.max(Math.round((run.cost_usd - llmCost) * 1000) / 1000, 0);
  const max = Math.max(...perAgent.map((r) => r.cost), infra, 0.001);

  return (
    <Card className={className}>
      <CardHeader>
        <CardDescription>Coût total de l’exécution</CardDescription>
        <CardTitle className="text-3xl tabular-nums">{formatCost(run.cost_usd)}</CardTitle>
        <CardAction>
          {run.langfuse_trace_url ? (
            <Button asChild variant="outline" size="sm">
              <a href={run.langfuse_trace_url} target="_blank" rel="noopener noreferrer">
                <ExternalLinkIcon />
                Ouvrir la trace Langfuse
              </a>
            </Button>
          ) : (
            <Button variant="outline" size="sm" disabled>
              Trace Langfuse indisponible
            </Button>
          )}
        </CardAction>
      </CardHeader>
      <CardContent>
        {perAgent.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Aucun coût pour l’instant : la chaîne de prévision tourne.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {perAgent.map((r) => (
              <CostLine
                key={r.agent}
                color={agentColor(r.agent)}
                label={agentLabel(r.agent)}
                hint={r.tin || r.tout ? `${formatInt(r.tin + r.tout)} tokens` : 'code, pas de LLM'}
                cost={r.cost}
                max={max}
              />
            ))}
            {infra > 0 && (
              <CostLine
                color="#94a3b8"
                label="Infra (Timestral, ClickHouse, relances)"
                cost={infra}
                max={max}
              />
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function CostLine({
  color,
  label,
  hint,
  cost,
  max,
}: {
  color: string;
  label: string;
  hint?: string;
  cost: number;
  max: number;
}) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <span className="size-2 shrink-0 rounded-full" style={{ background: color }} />
        <span className="truncate">{label}</span>
        {hint && <span className="truncate text-xs text-muted-foreground">{hint}</span>}
      </div>
      <span className="font-medium tabular-nums">{formatCost(cost)}</span>
      <div className="col-span-2 h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full"
          style={{ width: `${(cost / max) * 100}%`, background: color }}
        />
      </div>
    </li>
  );
}
