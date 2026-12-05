// Adapted from the shadcn `dashboard-01` block (section-cards). Generic KPI tiles.
import type { ReactNode } from 'react';

import { Card, CardAction, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export interface Kpi {
  label: string;
  value: ReactNode;
  /** Small badge top-right (e.g. a ReliabilityBadge). */
  badge?: ReactNode;
  /** First footer line (bold). */
  hint?: ReactNode;
  /** Second footer line (muted), e.g. the uncertainty or the comparison to naive. */
  sub?: ReactNode;
}

export function KpiCards({ items, className }: { items: Kpi[]; className?: string }) {
  return (
    <div
      className={cn(
        'grid grid-cols-1 gap-4 *:data-[slot=card]:bg-linear-to-t *:data-[slot=card]:from-primary/5 *:data-[slot=card]:to-card *:data-[slot=card]:shadow-xs @xl/main:grid-cols-2 @5xl/main:grid-cols-5 dark:*:data-[slot=card]:bg-card',
        className,
      )}
    >
      {items.map((k) => (
        <Card key={k.label} className="@container/card">
          <CardHeader>
            <CardDescription>{k.label}</CardDescription>
            <CardTitle className="num text-3xl font-semibold @[250px]/card:text-4xl">{k.value}</CardTitle>
            {k.badge && <CardAction>{k.badge}</CardAction>}
          </CardHeader>
          {(k.hint || k.sub) && (
            <CardFooter className="flex-col items-start gap-1 text-sm">
              {k.hint && <div className="font-medium">{k.hint}</div>}
              {k.sub && <div className="text-muted-foreground">{k.sub}</div>}
            </CardFooter>
          )}
        </Card>
      ))}
    </div>
  );
}
