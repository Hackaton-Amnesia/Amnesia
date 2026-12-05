import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { Backtest } from '@/lib/types';
import { cn } from '@/lib/utils';

const pct = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 });
const dec = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });

/** Compact backtest card (MASE face au naïf, couverture q10–q90, n séries). Always visible. */
export function BacktestCard({
  backtest,
  className,
}: {
  backtest: Backtest | null | undefined;
  className?: string;
}) {
  const bt = backtest ?? null;
  const beatsNaive = bt ? bt.mase < 1 : null;
  const coverageOk = bt ? bt.coverage_80 >= 0.7 && bt.coverage_80 <= 0.9 : null;
  return (
    <Card size="sm" className={cn('gap-3', className)}>
      <CardHeader>
        <CardTitle>Backtest</CardTitle>
        <CardDescription>28 jours cachés au modèle avant la date rejouée</CardDescription>
      </CardHeader>
      <CardContent>
        {!bt ? (
          <p className="text-sm text-muted-foreground">Backtest en cours…</p>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col">
              <span className="text-xs text-muted-foreground">Erreur face au naïf (MASE)</span>
              <span
                className={cn('num text-3xl font-semibold', beatsNaive ? 'text-reliable' : 'text-unreliable')}
              >
                {dec.format(bt.mase)}
              </span>
              <span className="text-xs text-muted-foreground">
                {beatsNaive
                  ? `${pct.format(1 - bt.mase)} d’erreur en moins que le naïf saisonnier`
                  : 'Pire que le naïf saisonnier'}
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-xs text-muted-foreground">Couverture q10–q90</span>
              <span className={cn('num text-3xl font-semibold', coverageOk ? 'text-reliable' : 'text-watch')}>
                {pct.format(bt.coverage_80)}
              </span>
              <span className="text-xs text-muted-foreground">cible 80 % (70–90 %)</span>
            </div>
            <p className="num col-span-2 text-xs text-muted-foreground">
              {bt.n_series} séries · WQL {dec.format(bt.wql)}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
