// Effet chiffré des actions approuvées, et là où la prévision se trompe. Les chiffres viennent
// du bloc `impact` et de `backtest.misses` de GET /runs/{id} : rien n'est calculé ici.
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { Run } from '@/lib/types';
import { cn } from '@/lib/utils';

const int = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const dec = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const pct = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 });
const usd = new Intl.NumberFormat('fr-FR', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="num text-2xl font-semibold">{value}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

export function ImpactCard({ run, className }: { run: Run; className?: string }) {
  const impact = run.impact ?? null;
  const misses = run.backtest?.misses ?? null;
  if (!impact && !misses) return null;
  const open = impact ? impact.needs_pending + impact.needs_rejected + impact.needs_uncovered : 0;
  const worst = misses?.worst[0];
  return (
    <Card size="sm" className={cn('gap-3', className)}>
      <CardHeader>
        <CardTitle>Impact des décisions</CardTitle>
        {impact && <CardDescription>{impact.summary}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {impact && (
          <div className="grid grid-cols-2 gap-3 @3xl/main:grid-cols-4">
            <Figure
              label="Ruptures couvertes"
              value={`${int.format(impact.needs_covered)} / ${int.format(impact.needs_total)}`}
              hint="par une action approuvée par un humain"
            />
            <Figure
              label="Unités sécurisées"
              value={int.format(impact.units_secured)}
              hint={`${int.format(impact.units_at_stake_median)} en jeu (médiane), ${int.format(impact.units_at_stake_q90)} (q90)`}
            />
            <Figure
              label="Ventes protégées"
              value={
                impact.revenue_protected_usd !== null
                  ? `≈ ${usd.format(impact.revenue_protected_usd)}`
                  : '—'
              }
              hint={impact.prices_known ? 'au dernier prix connu' : 'prix inconnus'}
            />
            <Figure
              label="Ruptures sans réponse"
              value={int.format(open)}
              hint={`${impact.needs_pending} en attente · ${impact.needs_rejected} refusée(s) · ${impact.needs_uncovered} sans action`}
            />
          </div>
        )}
        {misses && (
          <p className="text-sm">
            <span className="font-medium">Où la prévision se trompe : </span>
            {misses.n_worse_than_naive === 0 ? (
              'sur ce backtest, aucune série ne fait pire que le naïf saisonnier.'
            ) : (
              <>
                Timestral fait pire que le naïf saisonnier sur{' '}
                <span className="num">{misses.n_worse_than_naive}</span> série(s)
                {misses.share_worse_than_naive !== null &&
                  ` (${pct.format(misses.share_worse_than_naive)} du backtest)`}
                .
                {worst && (
                  <>
                    {' '}
                    La pire : <span className="num">{worst.series_id}</span>, MASE{' '}
                    <span className="num">{dec.format(worst.mase)}</span> contre{' '}
                    <span className="num">{dec.format(worst.naive_mase)}</span> pour le naïf.
                  </>
                )}
              </>
            )}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Stock simulé (M5 ne contient que des ventes). Rien ne part dans le monde réel : les
          actions approuvées sont exécutées en bac à sable.
        </p>
      </CardContent>
    </Card>
  );
}
