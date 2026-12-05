// Effet chiffré des actions approuvées, et là où la prévision se trompe. Les chiffres viennent
// du bloc `impact` et de `backtest.misses` de GET /runs/{id} : rien n'est calculé ici.
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Run } from '@/lib/types';
import { cn } from '@/lib/utils';

const int = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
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
  return (
    <Card size="sm" className={cn('gap-3', className)}>
      <CardHeader>
        <CardTitle>Impact des décisions</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {impact && (
          <div className="grid grid-cols-2 gap-3 @3xl/main:grid-cols-4">
            <Figure
              label="Ruptures couvertes"
              value={`${int.format(impact.needs_covered)} / ${int.format(impact.needs_total)}`}
              hint="approuvées par un humain"
            />
            <Figure
              label="Unités sécurisées"
              value={int.format(impact.units_secured)}
              hint={`sur ${int.format(impact.units_at_stake_median)} à ${int.format(impact.units_at_stake_q90)} en jeu`}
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
              hint={`dont ${impact.needs_pending} en attente`}
            />
          </div>
        )}
        {misses && (
          <p className="text-sm">
            <span className="font-medium">Limite : </span>
            {misses.n_worse_than_naive === 0 ? (
              'aucune série ne fait pire que le naïf.'
            ) : (
              <>
                la prévision fait pire que le naïf sur{' '}
                <span className="num">{misses.n_worse_than_naive}</span> série(s)
                {misses.share_worse_than_naive !== null &&
                  ` (${pct.format(misses.share_worse_than_naive)})`}
                .
              </>
            )}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Stock simulé · exécution en bac à sable.
        </p>
      </CardContent>
    </Card>
  );
}
