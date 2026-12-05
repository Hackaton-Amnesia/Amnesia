import { cn } from '@/lib/utils';

const fmt = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

export function formatQty(n: number): string {
  return fmt.format(n);
}

/**
 * A quantity always shown with its uncertainty: "310 (médiane) · 420 (q90)".
 * `size="lg"` for hero numbers on cards (projector), `edited` shows the human-set value first.
 */
export function QtyRange({
  median,
  q90,
  edited,
  unit,
  size = 'md',
  className,
}: {
  median: number;
  q90: number;
  /** Quantity set by the human (Decision edit); original median is shown struck through. */
  edited?: number | null;
  unit?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const big = { sm: 'text-sm', md: 'text-lg', lg: 'text-3xl' }[size];
  const small = { sm: 'text-xs', md: 'text-sm', lg: 'text-base' }[size];
  const hasEdit = edited !== undefined && edited !== null && edited !== median;
  return (
    <span className={cn('num inline-flex flex-wrap items-baseline gap-x-1.5', className)}>
      {hasEdit && (
        <>
          <span className={cn(big, 'font-semibold text-primary')}>{formatQty(edited)}</span>
          <span className={cn(small, 'text-muted-foreground')}>(validé)</span>
          <span className={cn(small, 'text-muted-foreground')}>·</span>
        </>
      )}
      <span className={cn(hasEdit ? small : big, 'font-semibold', hasEdit && 'line-through opacity-60')}>
        {formatQty(median)}
      </span>
      <span className={cn(small, 'text-muted-foreground')}>(médiane)</span>
      <span className={cn(small, 'text-muted-foreground')}>·</span>
      {q90 < median ? (
        // Transfert plafonné par ce que le magasin source peut céder : le q90 (souvent 0) n'a pas de sens.
        <span className={cn(small, 'text-muted-foreground')}>plafonné par le stock du magasin source</span>
      ) : (
        <>
          <span className={cn(hasEdit ? small : big, 'font-semibold text-muted-foreground')}>
            {formatQty(q90)}
          </span>
          <span className={cn(small, 'text-muted-foreground')}>(q90)</span>
        </>
      )}
      {unit && <span className={cn(small, 'text-muted-foreground')}>{unit}</span>}
    </span>
  );
}
