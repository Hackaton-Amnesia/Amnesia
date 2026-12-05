'use client';

// The five run KPIs (alertes, ruptures prévues, MASE, couverture q10–q90, coût).
// Backtest is "always visible" per issue #6: reuse this on every screen that needs it.

import { KpiCards } from './kpi-cards';
import { LoadingState } from './states';
import type { Run } from '@/lib/types';

const pct = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 });
const dec = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const usd = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });

export function RunKpiCards({ run, className }: { run: Run | undefined; className?: string }) {
  if (!run) return <LoadingState rows={1} className={className} />;
  const stockouts = run.alerts.filter((a) => a.days_to_stockout !== null);
  const soonest = stockouts.length ? Math.min(...stockouts.map((a) => a.days_to_stockout as number)) : null;
  const nStores = new Set(stockouts.flatMap((a) => a.store_ids)).size;
  const bt = run.backtest;
  return (
    <KpiCards
      className={className}
      items={[
        {
          label: 'Alertes',
          value: run.stockout_alerts?.length ?? run.alerts.length,
          hint: run.alerts[0]?.message ?? 'Aucune alerte',
        },
        {
          label: 'Ruptures prévues',
          value: nStores,
          hint: soonest !== null ? `magasins, la première dans ${soonest} jours` : 'aucune sur 28 jours',
          sub: 'Stock simulé (M5 ne contient que des ventes)',
        },
        {
          label: 'Erreur face au naïf (MASE)',
          value: bt ? dec.format(bt.mase) : '—',
          hint: bt ? (bt.mase < 1 ? 'Meilleur que le naïf saisonnier' : 'Pire que le naïf saisonnier') : 'Backtest en cours',
          sub: bt ? `WQL ${dec.format(bt.wql)} · ${bt.n_series} séries, 28 jours cachés` : undefined,
        },
        {
          label: 'Couverture q10–q90',
          value: bt ? pct.format(bt.coverage_80) : '—',
          hint: 'Cible : 80 % (entre 70 et 90 %)',
          sub: bt ? `${bt.n_series} séries` : undefined,
        },
        {
          label: 'Coût de l’exécution',
          value: usd.format(run.cost_usd),
          hint: `${run.timeline.length} étapes tracées`,
          sub: run.langfuse_trace_url ? (
            <a href={run.langfuse_trace_url} target="_blank" rel="noreferrer" className="underline">
              Trace Langfuse
            </a>
          ) : undefined,
        },
      ]}
    />
  );
}
