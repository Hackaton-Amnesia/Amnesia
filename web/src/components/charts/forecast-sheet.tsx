'use client';

// Side sheet: loads one series' forecast and shows the fan chart + backtest numbers + reliability.

import { CircleAlertIcon } from 'lucide-react';

import { ReliabilityBadge } from '@/components/shared/badges';
import { formatQty } from '@/components/shared/qty-range';
import { ErrorState, LoadingState } from '@/components/shared/states';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useForecast } from '@/hooks/queries';
import type { ForecastHorizon, ForecastResponse, Reliability } from '@/lib/types';

import { computeBacktestMetrics } from './backtest-metrics';
import { FanChart } from './fan-chart';
import { withItemNames } from '@/lib/item-names';

const dec = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const pct = new Intl.NumberFormat('fr-FR', {
  style: 'percent',
  maximumFractionDigits: 0,
  signDisplay: 'exceptZero',
});

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="num text-2xl font-semibold">{value}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

export function BacktestSummary({
  data,
  reliability,
}: {
  data: ForecastResponse;
  reliability?: Reliability;
}) {
  const m = computeBacktestMetrics(data);
  if (!m)
    return (
      <p className="text-sm text-muted-foreground">Pas de fenêtre de backtest pour cette série.</p>
    );
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Metric
          label="Erreur face au naïf (MASE)"
          value={m.mase !== null ? dec.format(m.mase) : '—'}
          hint={
            m.mase === null
              ? 'non calculable'
              : m.mase < 1
                ? 'meilleur que le naïf 7 j'
                : 'pire que le naïf 7 j'
          }
        />
        <Metric
          label="Erreur moyenne"
          value={`${dec.format(m.mae)} u/j`}
          hint="écart absolu moyen par jour"
        />
        <Metric
          label="Biais"
          value={m.bias !== null ? pct.format(m.bias) : '—'}
          hint={
            m.bias === null
              ? undefined
              : m.bias > 0
                ? 'le modèle surestime'
                : m.bias < 0
                  ? 'le modèle sous-estime'
                  : 'sans biais'
          }
        />
        <Metric
          label={`Total sur ${m.nDays} jours`}
          value={formatQty(m.totalActual)}
          hint={`réel · prédit ${formatQty(m.totalPredicted)}`}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Backtest : la prévision a été refaite sans voir les {m.nDays} derniers jours, puis comparée
        aux ventes réelles.
        {reliability &&
          ' Le verdict de fiabilité vient de la chaîne de prévision (MASE et couverture q10–q90).'}
      </p>
    </div>
  );
}

export function UnreliableNotice({ className }: { className?: string }) {
  return (
    <Alert className={className ?? 'border-unreliable/40 bg-unreliable/5 text-unreliable'}>
      <CircleAlertIcon />
      <AlertTitle>Prévision pas fiable — l’agent reste prudent</AlertTitle>
      <AlertDescription>
        Sur la fenêtre de backtest, le modèle se trompe trop ou sa fourchette ne couvre pas les
        ventes réelles. Aucun transfert agressif n’est proposé sur ce produit.
      </AlertDescription>
    </Alert>
  );
}

export interface ForecastSheetProps {
  runId: string | null | undefined;
  seriesId: string | null | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Verdict from the forecast chain (e.g. DeptItem.reliability). */
  reliability?: Reliability;
  /** Optional heading (defaults to the series id). */
  title?: string;
  description?: string;
  horizon?: ForecastHorizon;
}

export function ForecastSheet({
  runId,
  seriesId,
  open,
  onOpenChange,
  reliability,
  title,
  description,
  horizon = 28,
}: ForecastSheetProps) {
  const forecast = useForecast(open ? runId : null, open ? seriesId : null, horizon);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto data-[side=right]:sm:max-w-4xl">
        <SheetHeader>
          <SheetTitle className="num flex flex-wrap items-center gap-2 text-xl">
            {title ?? (seriesId ? withItemNames(seriesId) : 'Prévision')}
            {reliability && <ReliabilityBadge reliability={reliability} />}
          </SheetTitle>
          <SheetDescription>
            {description ??
              `Demande prévue sur ${horizon === 28 ? '28 jours' : '13 semaines'} : médiane et fourchette q10–q90, avec la zone de backtest.`}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 px-4 pb-6">
          {reliability === 'unreliable' && <UnreliableNotice />}
          {!seriesId ? (
            <p className="text-sm text-muted-foreground">Aucune série sélectionnée.</p>
          ) : forecast.isLoading ? (
            <LoadingState label="Chargement de la prévision…" rows={2} />
          ) : forecast.error ? (
            <ErrorState
              title="Impossible de charger la prévision"
              error={forecast.error}
              onRetry={() => forecast.refetch()}
            />
          ) : forecast.data ? (
            <>
              <FanChart data={forecast.data} height={400} />
              <BacktestSummary data={forecast.data} reliability={reliability} />
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
