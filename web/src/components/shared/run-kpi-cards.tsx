'use client';

// The four run KPIs (ruptures prévues, MASE, couverture q10–q90, coût). Alerts live in the
// alert summary bar above them.
// Backtest is "always visible" per issue #6: reuse this on every screen that needs it.

import { KpiCards } from './kpi-cards';
import { LoadingState } from './states';
import type { Run } from '@/lib/types';

const pct = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 });
const dec = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const usd = new Intl.NumberFormat('fr-FR', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
});

export function RunKpiCards({ run, className }: { run: Run | undefined; className?: string }) {
  if (!run) return <LoadingState rows={1} className={className} />;
  const stockouts = run.alerts.filter((a) => a.days_to_stockout !== null);
  const soonest = stockouts.length
    ? Math.min(...stockouts.map((a) => a.days_to_stockout as number))
    : null;
  const nStores = new Set(stockouts.flatMap((a) => a.store_ids)).size;
  const bt = run.backtest;
  // Le naïf saisonnier, mesuré sur les mêmes séries, n'a pas un MASE de 1 : on compare aux deux.
  const naive = bt?.naive_mase && bt.naive_mase > 0 ? bt.naive_mase : null;
  const beatsNaive = bt ? bt.mase < (naive ?? 1) : false;
  const coverageOk = bt ? bt.coverage_80 >= 0.7 && bt.coverage_80 <= 0.9 : false;
  return (
    <KpiCards
      className={className}
      items={[
        {
          label: 'Magasins en rupture prévue',
          term: 'jours_rupture',
          value: nStores,
          hint: soonest !== null ? `la première dans ${soonest} jours` : 'aucune sur 28 jours',
          help: (
            <>
              Magasins dont le stock tombera à zéro dans les 28 prochains jours si la demande suit
              la prévision médiane. Stock simulé : M5 ne contient que des ventes.
            </>
          ),
          sub: `${run.stockout_alerts?.length ?? run.alerts.length} alerte(s) levée(s) sans question posée`,
        },
        {
          label: 'Erreur face au naïf',
          term: 'mase',
          value: bt ? dec.format(bt.mase) : '—',
          hint: bt
            ? naive !== null
              ? beatsNaive
                ? `naïf : ${dec.format(naive)}, soit ${pct.format(1 - bt.mase / naive)} d’erreur en moins`
                : `pire que le naïf (${dec.format(naive)})`
              : beatsNaive
                ? `${pct.format(1 - bt.mase)} d’erreur en moins`
                : 'pire que le naïf'
            : 'backtest en cours',
          tone: bt ? (beatsNaive ? 'good' : 'bad') : undefined,
          help: (
            <>
              MASE mesuré sur le backtest : 28 jours cachés au modèle. Plus il est bas, mieux
              c’est. Il se compare au MASE du naïf saisonnier (les ventes de la semaine
              précédente, répétées) mesuré sur les mêmes séries.
            </>
          ),
          sub: bt ? `${bt.n_series} séries · WQL ${dec.format(bt.wql)}` : undefined,
        },
        {
          label: 'Couverture q10–q90',
          term: 'couverture',
          value: bt ? pct.format(bt.coverage_80) : '—',
          hint: 'cible 80 % (70–90 %)',
          tone: bt ? (coverageOk ? 'good' : 'warn') : undefined,
          sub: bt ? `Mesurée sur ${bt.n_series} séries, 28 jours cachés` : undefined,
        },
        {
          label: 'Coût de l’exécution',
          term: 'execution',
          value: usd.format(run.cost_usd),
          hint: run.langfuse_trace_url ? (
            <a
              href={run.langfuse_trace_url}
              target="_blank"
              rel="noreferrer"
              className="text-primary underline-offset-4 hover:underline"
            >
              Voir la trace Langfuse
            </a>
          ) : (
            `${run.timeline.length} étapes tracées`
          ),
          help: (
            <>
              Somme des appels aux modèles pour cette exécution, tracés dans Langfuse (durée,
              jetons, coût par étape).
            </>
          ),
          sub: `${run.timeline.length} étapes tracées`,
        },
      ]}
    />
  );
}
