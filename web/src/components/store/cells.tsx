// Small presentational cells shared by the store director screens.

import { Badge } from '@/components/ui/badge';
import { formatQty } from '@/components/shared/qty-range';
import type { SignalKind } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Stock-out threshold used for red highlighting (days). */
export const STOCKOUT_ALERT_DAYS = 14;

export function isAtRisk(days: number | null): boolean {
  return days !== null && days < STOCKOUT_ALERT_DAYS;
}

/** "9 j" in red when < 14 days; "> 28 j" when no stock-out within the horizon. */
export function DaysToStockout({ days, className }: { days: number | null; className?: string }) {
  if (days === null) return <span className={cn('num text-muted-foreground', className)}>&gt; 28 j</span>;
  return (
    <span
      className={cn(
        'num font-semibold',
        isAtRisk(days) ? 'rounded bg-unreliable/10 px-1.5 py-0.5 text-unreliable' : 'text-foreground',
        className,
      )}
    >
      {days} j
    </span>
  );
}

/** "310 · 420" with small labels (median · q90). */
export function DemandCell({ median, q90 }: { median: number; q90: number }) {
  return (
    <span className="num inline-flex items-baseline gap-1">
      <span className="font-semibold">{formatQty(median)}</span>
      <span className="text-xs text-muted-foreground">·</span>
      <span className="text-muted-foreground">{formatQty(q90)}</span>
    </span>
  );
}

/** Signed gap stock − demand: red when negative (need). */
export function GapCell({ median, q90 }: { median: number; q90: number }) {
  const sign = (n: number) => (n > 0 ? `+${formatQty(n)}` : formatQty(n));
  return (
    <span className="num inline-flex items-baseline gap-1">
      <span className={cn('font-semibold', median < 0 ? 'text-unreliable' : 'text-reliable')}>{sign(median)}</span>
      <span className="text-xs text-muted-foreground">·</span>
      <span className={cn('text-sm', q90 < 0 ? 'text-unreliable/80' : 'text-muted-foreground')}>{sign(q90)}</span>
    </span>
  );
}

const KIND_LABELS: Record<SignalKind, string> = { need: 'Besoin', surplus: 'Excédent', ok: 'OK' };
const KIND_CLASSES: Record<SignalKind, string> = {
  need: 'border-unreliable/30 bg-unreliable/10 text-unreliable',
  surplus: 'border-watch/30 bg-watch/10 text-watch',
  ok: 'border-border bg-muted text-muted-foreground',
};

export function SignalKindBadge({ kind }: { kind: SignalKind }) {
  return (
    <Badge variant="outline" className={KIND_CLASSES[kind]}>
      {KIND_LABELS[kind]}
    </Badge>
  );
}
