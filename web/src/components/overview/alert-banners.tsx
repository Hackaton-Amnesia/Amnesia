'use client';

import { ChevronRightIcon, SirenIcon, TrendingUpIcon, TriangleAlertIcon } from 'lucide-react';

import { ReliabilityBadge, StateBadge } from '@/components/shared/badges';
import type { Alert, StateId } from '@/lib/types';
import { cn } from '@/lib/utils';
import { withItemNames } from '@/lib/item-names';

const SEVERITY_CLASSES: Record<Alert['severity'], string> = {
  high: 'border-unreliable/50 bg-unreliable/10 hover:bg-unreliable/15',
  medium: 'border-watch/50 bg-watch/10 hover:bg-watch/15',
  low: 'border-border bg-muted/40 hover:bg-muted',
};
const SEVERITY_ICON_CLASSES: Record<Alert['severity'], string> = {
  high: 'text-unreliable',
  medium: 'text-watch',
  low: 'text-muted-foreground',
};

/**
 * Run alerts as clickable banners (the trigger: nobody asked a question).
 * Clicking one calls onSelect(state) so the graph filters to that state.
 */
export function AlertBanners({
  alerts,
  activeState,
  onSelect,
  className,
}: {
  alerts: Alert[];
  activeState?: StateId | null;
  onSelect?: (alert: Alert) => void;
  className?: string;
}) {
  if (alerts.length === 0) return null;
  const order = { high: 0, medium: 1, low: 2 } as const;
  const sorted = [...alerts].sort((a, b) => order[a.severity] - order[b.severity]);
  const [first, ...rest] = sorted;

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <AlertBanner alert={first} big active={activeState === first.state_id} onSelect={onSelect} />
      {rest.length > 0 && (
        <div className="grid gap-2 md:grid-cols-2">
          {rest.map((a) => (
            <AlertBanner
              key={a.alert_id}
              alert={a}
              active={activeState === a.state_id}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function AlertBanner({
  alert,
  big,
  active,
  onSelect,
}: {
  alert: Alert;
  big?: boolean;
  active?: boolean;
  onSelect?: (alert: Alert) => void;
}) {
  const Icon =
    alert.days_to_stockout === null
      ? TrendingUpIcon
      : alert.severity === 'high'
        ? SirenIcon
        : TriangleAlertIcon;
  return (
    <button
      type="button"
      onClick={() => onSelect?.(alert)}
      className={cn(
        'flex w-full cursor-pointer items-center gap-3 rounded-lg border text-left transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        big ? 'p-4' : 'p-3',
        SEVERITY_CLASSES[alert.severity],
        active && 'ring-2 ring-primary',
      )}
      title="Filtrer le graphe sur cet État"
    >
      <Icon
        className={cn('shrink-0', big ? 'size-7' : 'size-5', SEVERITY_ICON_CLASSES[alert.severity])}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span
          className={cn(
            'font-semibold first-letter:uppercase',
            big ? 'text-lg md:text-xl' : 'text-sm',
          )}
        >
          {withItemNames(alert.message)}
        </span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <StateBadge state={alert.state_id} full />
          <span className="num">{alert.store_ids.join(', ')}</span>
          <ReliabilityBadge reliability={alert.reliability} />
          <span>Détecté par la chaîne de prévision, sans question posée</span>
        </span>
      </div>
      <span className="hidden shrink-0 items-center gap-1 text-sm font-medium text-primary sm:inline-flex">
        {active ? 'Filtré' : 'Voir sur le graphe'}
        <ChevronRightIcon className="size-4" />
      </span>
    </button>
  );
}
