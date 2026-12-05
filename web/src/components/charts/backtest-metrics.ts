// Backtest metrics recomputed client-side from GET /runs/{id}/forecast (no per-series metrics in the API).

import type { ForecastResponse } from '@/lib/types';

export interface BacktestMetrics {
  nDays: number;
  /** Mean absolute error over the backtest window (units / day). */
  mae: number;
  /** MAE / in-sample MAE of the 7-day seasonal naive (history before the window). Null if not computable. */
  mase: number | null;
  /** (Σ predicted − Σ actual) / Σ actual. */
  bias: number | null;
  totalActual: number;
  totalPredicted: number;
}

/** Recomputes simple backtest metrics from the series returned by GET /forecast. */
export function computeBacktestMetrics(data: ForecastResponse, seasonLag = 7): BacktestMetrics | null {
  const { actual, predicted, ts } = data.backtest;
  const n = Math.min(actual.length, predicted.length);
  if (n === 0) return null;
  let absErr = 0;
  let totalActual = 0;
  let totalPredicted = 0;
  for (let i = 0; i < n; i++) {
    absErr += Math.abs(predicted[i] - actual[i]);
    totalActual += actual[i];
    totalPredicted += predicted[i];
  }
  const mae = absErr / n;

  // Seasonal-naive scale on the history strictly before the backtest window.
  const startIdx = data.ts.indexOf(ts[0]);
  const train = (startIdx > 0 ? data.history.slice(0, startIdx) : []).filter((v): v is number => v !== null);
  let scale = 0;
  let m = 0;
  for (let i = seasonLag; i < train.length; i++) {
    scale += Math.abs(train[i] - train[i - seasonLag]);
    m++;
  }
  const mase = m > 0 && scale > 0 ? mae / (scale / m) : null;
  const bias = totalActual > 0 ? (totalPredicted - totalActual) / totalActual : null;
  return { nDays: n, mae, mase, bias, totalActual, totalPredicted };
}
