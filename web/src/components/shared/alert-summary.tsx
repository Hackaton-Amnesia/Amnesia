'use client';

// One compact alert bar (the trigger: nobody asked a question). Shows the most severe alert;
// « Voir les N alertes » expands the full list. Each alert is clickable (filter / fly to its state).

import {
  ChevronDownIcon,
  ChevronRightIcon,
  SirenIcon,
  TrendingUpIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useState } from 'react';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { STATE_LABELS } from '@/lib/constants';
import type { Alert, StateId } from '@/lib/types';
import { cn } from '@/lib/utils';

import { ReliabilityBadge, StateBadge } from './badges';
import { StoreText } from './store-name';
import { withItemNames } from '@/lib/item-names';

const ORDER = { high: 0, medium: 1, low: 2 } as const;

export function sortAlerts(alerts: Alert[]): Alert[] {
  return [...alerts].sort(
    (a, b) =>
      ORDER[a.severity] - ORDER[b.severity] ||
      (a.days_to_stockout ?? 99) - (b.days_to_stockout ?? 99),
  );
}

function AlertIcon({ alert, className }: { alert: Alert; className?: string }) {
  if (alert.days_to_stockout === null) return <TrendingUpIcon className={className} />;
  return alert.severity === 'high' ? (
    <SirenIcon className={className} />
  ) : (
    <TriangleAlertIcon className={className} />
  );
}

const SEVERITY_TEXT: Record<Alert['severity'], string> = {
  high: 'text-unreliable',
  medium: 'text-watch',
  low: 'text-muted-foreground',
};

export function AlertSummary({
  alerts,
  onSelect,
  activeState,
  actionLabel = 'Voir sur le graphe',
  defaultOpen = false,
  className,
}: {
  alerts: Alert[];
  /** Called when an alert (or the main action) is clicked. */
  onSelect?: (alert: Alert) => void;
  /** Highlights alerts of this state (e.g. current graph filter). */
  activeState?: StateId | null;
  /** Label of the action link on each alert. */
  actionLabel?: string;
  defaultOpen?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (alerts.length === 0) return null;
  const sorted = sortAlerts(alerts);
  const top = sorted[0];
  const high = top.severity === 'high';

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn(
        'rounded-xl border',
        high ? 'border-unreliable/20 bg-unreliable/[0.04]' : 'border-watch/25 bg-watch/[0.05]',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <span
          className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-full',
            high ? 'bg-unreliable/10 text-unreliable' : 'bg-watch/10 text-watch',
          )}
        >
          <AlertIcon alert={top} className="size-5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <button
            type="button"
            onClick={() => onSelect?.(top)}
            className="cursor-pointer text-left text-base font-semibold first-letter:uppercase hover:underline md:text-lg"
            title={actionLabel}
          >
            <StoreText text={top.message} />
          </button>
          <span className="text-sm text-muted-foreground">
            Détectée automatiquement, sans question posée
            {sorted.length > 1 &&
              ` · ${sorted.length - 1} autre${sorted.length > 2 ? 's' : ''} alerte${sorted.length > 2 ? 's' : ''}`}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {onSelect && (
            <button
              type="button"
              onClick={() => onSelect(top)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-primary hover:bg-primary/10"
            >
              {activeState === top.state_id ? 'Filtré' : actionLabel}
              <ChevronRightIcon className="size-4" />
            </button>
          )}
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-muted-foreground hover:bg-background/70 hover:text-foreground"
            >
              {open ? 'Masquer' : sorted.length > 1 ? `Les ${sorted.length} alertes` : 'Détails'}
              <ChevronDownIcon
                className={cn('size-4 transition-transform', open && 'rotate-180')}
              />
            </button>
          </CollapsibleTrigger>
        </div>
      </div>
      <CollapsibleContent>
        <ul className="flex flex-col border-t border-inherit">
          {sorted.map((a) => {
            return (
              <li key={a.alert_id} className="border-b border-inherit last:border-b-0">
                <button
                  type="button"
                  onClick={() => onSelect?.(a)}
                  className={cn(
                    'flex w-full cursor-pointer items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-background/60',
                    activeState === a.state_id && 'bg-background/70',
                  )}
                  title={`${actionLabel} · ${STATE_LABELS[a.state_id]}`}
                >
                  <AlertIcon
                    alert={a}
                    className={cn('mt-0.5 size-4 shrink-0', SEVERITY_TEXT[a.severity])}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-[0.9375rem] font-medium first-letter:uppercase">
                      <StoreText text={withItemNames(a.message)} />
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                      <StateBadge state={a.state_id} full variant="quiet" />
                      <StoreText text={a.store_ids.join(', ')} />
                      <span className="inline-flex items-center gap-1">
                        prévision <ReliabilityBadge reliability={a.reliability} variant="quiet" />
                      </span>
                    </span>
                  </span>
                  <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            );
          })}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
