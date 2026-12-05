'use client';

// Langfuse scores of a run: summary chips (hil_decision approve/edit/reject counts, numeric
// scores like mase / coverage_80 averaged) + full table.

import { CheckIcon, ExternalLinkIcon, PencilIcon, XIcon, type LucideIcon } from 'lucide-react';
import { useMemo } from 'react';

import { EmptyState } from '@/components/shared/states';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';

import { formatClock, shortId } from './lf-format';
import type { LfScore } from './model';

const DECISION_STYLE: Record<string, { label: string; icon: LucideIcon; className: string }> = {
  approve: { label: 'approuvé', icon: CheckIcon, className: 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300' },
  edit: { label: 'modifié', icon: PencilIcon, className: 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300' },
  reject: { label: 'rejeté', icon: XIcon, className: 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300' },
};

const NUM = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 3 });

function formatValue(v: LfScore['value']): string {
  if (v === null) return '—';
  if (typeof v === 'number') return NUM.format(v);
  if (typeof v === 'boolean') return v ? 'vrai' : 'faux';
  return v;
}

interface Summary {
  categorical: { name: string; counts: [string, number][] }[];
  numeric: { name: string; avg: number; n: number; min: number; max: number }[];
}

function summarize(scores: LfScore[]): Summary {
  const cat = new Map<string, Map<string, number>>();
  const num = new Map<string, number[]>();
  for (const s of scores) {
    if (typeof s.value === 'number' && s.dataType !== 'CATEGORICAL') {
      num.set(s.name, [...(num.get(s.name) ?? []), s.value]);
    } else if (s.value !== null) {
      const m = cat.get(s.name) ?? new Map<string, number>();
      const key = String(s.value);
      m.set(key, (m.get(key) ?? 0) + 1);
      cat.set(s.name, m);
    }
  }
  const order = ['approve', 'edit', 'reject'];
  return {
    categorical: [...cat.entries()].map(([name, m]) => ({
      name,
      counts: [...m.entries()].sort(
        (a, b) => (order.indexOf(a[0]) + 1 || 99) - (order.indexOf(b[0]) + 1 || 99) || b[1] - a[1],
      ),
    })),
    numeric: [...num.entries()].map(([name, vs]) => ({
      name,
      n: vs.length,
      avg: vs.reduce((a, b) => a + b, 0) / vs.length,
      min: Math.min(...vs),
      max: Math.max(...vs),
    })),
  };
}

export function LangfuseScoreChips({ scores, className }: { scores: LfScore[]; className?: string }) {
  const sum = useMemo(() => summarize(scores), [scores]);
  if (!scores.length) return null;
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      {sum.categorical.map((c) => (
        <div key={c.name} className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-xs text-muted-foreground">{c.name}</span>
          {c.counts.map(([value, n]) => {
            const st = DECISION_STYLE[value];
            const Icon = st?.icon;
            return (
              <span
                key={value}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums',
                  st?.className ?? 'bg-muted',
                )}
              >
                {Icon && <Icon className="size-3" aria-hidden />}
                {st?.label ?? value} · {n}
              </span>
            );
          })}
        </div>
      ))}
      {sum.numeric.map((s) => (
        <span
          key={s.name}
          className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-0.5 text-xs tabular-nums"
          title={s.n > 1 ? `min ${NUM.format(s.min)} · max ${NUM.format(s.max)}` : undefined}
        >
          <span className="font-mono text-muted-foreground">{s.name}</span>
          <span className="font-semibold">{NUM.format(s.avg)}</span>
          {s.n > 1 && <span className="text-muted-foreground">(moy. de {s.n})</span>}
        </span>
      ))}
    </div>
  );
}

export function LangfuseScores({
  scores,
  traceUrlFor,
  className,
}: {
  scores: LfScore[];
  /** Deep link builder for a trace (optional). */
  traceUrlFor?: (traceId: string, observationId?: string | null) => string | null;
  className?: string;
}) {
  if (!scores.length) {
    return (
      <EmptyState
        className={className}
        title="Aucun score Langfuse"
        description="Les décisions humaines (hil_decision) et les métriques de prévision (mase, coverage_80…) apparaîtront ici."
      />
    );
  }
  return (
    <div className={cn('flex flex-col gap-3', className)}>
      <LangfuseScoreChips scores={scores} />
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Heure</TableHead>
              <TableHead>Score</TableHead>
              <TableHead>Valeur</TableHead>
              <TableHead>Commentaire</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Trace</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {scores.map((s) => {
              const st = typeof s.value === 'string' ? DECISION_STYLE[s.value] : undefined;
              const url = s.traceId ? traceUrlFor?.(s.traceId, s.observationId) : null;
              return (
                <TableRow key={s.id}>
                  <TableCell className="text-xs tabular-nums">{formatClock(s.timestamp)}</TableCell>
                  <TableCell className="font-mono text-xs">{s.name}</TableCell>
                  <TableCell>
                    <span
                      className={cn(
                        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums',
                        st?.className,
                      )}
                    >
                      {st?.label ?? formatValue(s.value)}
                    </span>
                  </TableCell>
                  <TableCell className="max-w-[320px] truncate text-xs" title={s.comment ?? undefined}>
                    {s.comment ?? '—'}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{s.source ?? '—'}</TableCell>
                  <TableCell className="text-xs">
                    {s.traceId ? (
                      url ? (
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-primary hover:underline"
                        >
                          {shortId(s.traceId)}
                          <ExternalLinkIcon className="size-3" />
                        </a>
                      ) : (
                        <span className="font-mono">{shortId(s.traceId)}</span>
                      )
                    ) : (
                      '—'
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
