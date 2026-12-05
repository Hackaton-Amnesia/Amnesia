'use client';

import { useRunContext } from '@/components/providers/run-context';

import { RunKpiCards as RunKpiCardsView } from './run-kpi-cards';
import { ErrorState } from './states';

/** RunKpiCards bound to the current run (RunProvider). */
export function CurrentRunKpiCards({ className }: { className?: string }) {
  const { run, error } = useRunContext();
  if (error) return <ErrorState title="Impossible de charger l’exécution" error={error} />;
  return <RunKpiCardsView run={run} className={className} />;
}
