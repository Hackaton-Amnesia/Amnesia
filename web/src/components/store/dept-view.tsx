'use client';

// Rayon drill-down: items of one dept in one store; click an item → fan chart (ForecastSheet).

import { CircleAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import { ForecastSheet } from '@/components/charts/forecast-sheet';
import { useRunContext } from '@/components/providers/run-context';
import { ReliabilityBadge, StateBadge } from '@/components/shared/badges';
import {
  dataTableColumnHelper,
  DataTable,
  type DataTableColumn,
} from '@/components/shared/data-table';
import { formatQty } from '@/components/shared/qty-range';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useDeptItems } from '@/hooks/queries';
import { stateOfStore } from '@/lib/constants';
import type { DeptItem } from '@/lib/types';

import { DaysToStockout, DemandCell, isAtRisk, SignalKindBadge } from './cells';
import { ItemName } from '@/components/shared/item-name';
import { deptName, itemLabel } from '@/lib/item-names';

const col = dataTableColumnHelper<DeptItem>();

const KIND_ORDER: Record<DeptItem['kind'], number> = { need: 0, surplus: 1, ok: 2 };
const REL_ORDER: Record<DeptItem['reliability'], number> = { unreliable: 0, watch: 1, reliable: 2 };

const itemColumns: DataTableColumn<DeptItem>[] = [
  col.accessor('item_id', {
    header: 'Produit',
    cell: ({ row }) => (
      <span className="flex flex-col gap-0.5">
        <ItemName id={row.original.item_id} className="font-medium" />
        {row.original.reliability === 'unreliable' && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-unreliable">
            <CircleAlertIcon className="size-3.5" />
            pas fiable — l’agent reste prudent
          </span>
        )}
      </span>
    ),
  }),
  col.accessor('on_hand', {
    header: 'Stock',
    cell: ({ row }) =>
      row.original.stock_known === false ? (
        <span className="text-muted-foreground" title="Pas encore fourni par l’API">
          —
        </span>
      ) : (
        <span className="num font-semibold">{formatQty(row.original.on_hand)}</span>
      ),
  }),
  col.accessor('demand_median', {
    header: 'Demande 28 j (médiane · q90)',
    cell: ({ row }) =>
      row.original.stock_known === false ? (
        <span className="text-muted-foreground" title="Pas encore fourni par l’API">
          —
        </span>
      ) : (
        <DemandCell median={row.original.demand_median} q90={row.original.demand_q90} />
      ),
  }),
  col.accessor((r) => r.days_to_stockout ?? Number.POSITIVE_INFINITY, {
    id: 'days_to_stockout',
    header: 'Jours avant rupture',
    cell: ({ row }) => <DaysToStockout days={row.original.days_to_stockout} />,
  }),
  col.accessor((r) => KIND_ORDER[r.kind], {
    id: 'kind',
    header: 'Signal',
    cell: ({ row }) => <SignalKindBadge kind={row.original.kind} />,
  }),
  col.accessor((r) => REL_ORDER[r.reliability], {
    id: 'reliability',
    header: 'Fiabilité',
    cell: ({ row }) => <ReliabilityBadge reliability={row.original.reliability} />,
  }),
];

export function DeptView({ storeId, deptId }: { storeId: string; deptId: string }) {
  const { runId, hrefWithRun, error: runError, isLoading: runLoading } = useRunContext();
  const items = useDeptItems(runId, storeId, deptId);
  const [selected, setSelected] = useState<DeptItem | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const stats = useMemo(() => {
    const list = items.data?.items ?? [];
    return {
      n: list.length,
      need: list.filter((i) => i.kind === 'need').length,
      surplus: list.filter((i) => i.kind === 'surplus').length,
      soon: list.filter((i) => isAtRisk(i.days_to_stockout)).length,
      unreliable: list.filter((i) => i.reliability === 'unreliable').length,
    };
  }, [items.data]);

  return (
    <div className="flex flex-col gap-6">
      <Breadcrumb>
        <BreadcrumbList className="text-base">
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link href={hrefWithRun(`/magasins/${storeId}`)} className="num">
                Magasin {storeId}
              </Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>Rayon {deptName(deptId)}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-3xl font-semibold tracking-tight">Rayon {deptName(deptId)}</h1>
          <span className="num text-lg text-muted-foreground">
            {deptId} · {storeId}
          </span>
          <StateBadge state={stateOfStore(storeId)} full />
        </div>
        {items.data && (
          <p className="num text-muted-foreground">
            {stats.n} produits · {stats.need} en besoin · {stats.surplus} en excédent · {stats.soon}{' '}
            ruptures avant 14 j
            {stats.unreliable > 0 && (
              <span className="font-medium text-unreliable"> · {stats.unreliable} pas fiables</span>
            )}
          </p>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Produits du rayon</CardTitle>
          <CardDescription>
            Stock simulé contre demande prévue sur 28 jours. Cliquez sur un produit pour voir sa
            courbe en éventail et son backtest.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {runError ? (
            <ErrorState title="Impossible de charger l’exécution" error={runError} />
          ) : !runId && !runLoading ? (
            <EmptyState
              title="Aucune exécution"
              description="Lancez une exécution pour voir les prévisions."
            />
          ) : items.isLoading || !runId ? (
            <LoadingState label="Chargement des produits…" rows={4} />
          ) : items.error ? (
            <ErrorState
              title="Impossible de charger le rayon"
              error={items.error}
              onRetry={() => items.refetch()}
            />
          ) : !items.data || items.data.items.length === 0 ? (
            <EmptyState
              title="Aucun produit"
              description="Aucune série prévue pour ce rayon dans ce magasin."
            />
          ) : (
            <DataTable
              data={items.data.items}
              columns={itemColumns}
              getRowId={(i) => i.series_id}
              onRowClick={(i) => {
                setSelected(i);
                setSheetOpen(true);
              }}
              pageSize={15}
            />
          )}
        </CardContent>
      </Card>

      <ForecastSheet
        runId={runId}
        seriesId={selected?.series_id}
        reliability={selected?.reliability}
        title={selected ? `${itemLabel(selected.item_id)} · ${storeId}` : undefined}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
      />
    </div>
  );
}
