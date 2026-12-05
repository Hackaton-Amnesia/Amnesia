'use client';

// "Entrants" / "Sortants" lists of a store's flows. Each row opens the decision panel.

import { ArrowDownLeftIcon, ArrowUpRightIcon, FactoryIcon } from 'lucide-react';

import { ActionStatusBadge, ReliabilityBadge } from '@/components/shared/badges';
import { QtyRange } from '@/components/shared/qty-range';
import { EmptyState } from '@/components/shared/states';
import { SUPPLIER_NODE_ID } from '@/lib/constants';
import type { FlowEdge } from '@/lib/types';
import { cn } from '@/lib/utils';
import { deptName, itemName } from '@/lib/item-names';

function counterpartLabel(id: string): string {
  return id === SUPPLIER_NODE_ID ? 'Fournisseur' : id;
}

export function FlowList({
  title,
  direction,
  edges,
  onSelect,
  className,
}: {
  title: string;
  direction: 'in' | 'out';
  edges: FlowEdge[];
  onSelect: (edge: FlowEdge) => void;
  className?: string;
}) {
  const Icon = direction === 'in' ? ArrowDownLeftIcon : ArrowUpRightIcon;
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <h3 className="flex items-center gap-2 font-semibold">
        <Icon className="size-4 text-muted-foreground" />
        {title}
        <span className="num text-sm font-normal text-muted-foreground">({edges.length})</span>
      </h3>
      {edges.length === 0 ? (
        <EmptyState
          className="p-4"
          title={direction === 'in' ? 'Aucun flux entrant' : 'Aucun flux sortant'}
          description="Rien de proposé pour ce périmètre."
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {edges.map((e) => {
            const other = direction === 'in' ? e.source : e.target;
            return (
              <li key={e.id}>
                <button
                  type="button"
                  onClick={() => onSelect(e)}
                  className={cn(
                    'flex w-full flex-col gap-1.5 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                    e.status === 'pending' && 'border-primary/40',
                    e.status === 'rejected' && 'opacity-60',
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium">
                      {other === SUPPLIER_NODE_ID && (
                        <FactoryIcon className="size-4 text-muted-foreground" />
                      )}
                      {e.kind === 'transfer' ? 'Transfert' : 'Commande'}{' '}
                      {direction === 'in' ? 'depuis' : 'vers'}{' '}
                      <span className="num">{counterpartLabel(other)}</span>
                    </span>
                    <ActionStatusBadge status={e.status} />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="num text-sm text-muted-foreground">
                      {itemName(e.item_id)} · {deptName(e.dept_id)}
                    </span>
                    <ReliabilityBadge reliability={e.reliability} />
                  </div>
                  <QtyRange median={e.qty_median} q90={e.qty_q90} size="sm" unit="unités" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
