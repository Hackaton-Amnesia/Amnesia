'use client';

// STORE DIRECTOR view: KPIs, rayons (stock vs forecast demand), local flow graph and flow lists.

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';

import { DecisionPanel } from '@/components/decisions/decision-panel';
import { FlowGraphLegend, FlowGraphView } from '@/components/graph/flow-graph';
import { useRunContext } from '@/components/providers/run-context';
import { ReliabilityBadge } from '@/components/shared/badges';
import {
  dataTableColumnHelper,
  DataTable,
  type DataTableColumn,
} from '@/components/shared/data-table';
import { KpiCards } from '@/components/shared/kpi-cards';
import { formatQty } from '@/components/shared/qty-range';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useFlowGraph, useStoreSummary } from '@/hooks/queries';
import { deptLabel, stateOfStore, storeLongLabel } from '@/lib/constants';
import type { DeptSummary, FlowEdge, StoreSummary } from '@/lib/types';

import { DaysToStockout, DemandCell, GapCell, isAtRisk } from './cells';
import { FlowList } from './flow-list';
import { buildStoreFlowGraph } from './store-flow-graph';

const col = dataTableColumnHelper<DeptSummary>();
const pct = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 });

const deptColumns: DataTableColumn<DeptSummary>[] = [
  col.accessor('dept_id', {
    header: 'Rayon',
    cell: ({ row }) => (
      <span className="flex flex-col">
        <span className="font-medium">{deptLabel(row.original.dept_id)}</span>
        <span className="num text-xs text-muted-foreground">{row.original.dept_id}</span>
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
  col.accessor('gap_median', {
    header: 'Écart stock − demande',
    cell: ({ row }) =>
      row.original.stock_known === false ? (
        <span className="text-muted-foreground" title="Pas encore fourni par l’API">
          —
        </span>
      ) : (
        <GapCell median={row.original.gap_median} q90={row.original.gap_q90} />
      ),
  }),
  col.accessor((r) => r.days_to_stockout ?? Number.POSITIVE_INFINITY, {
    id: 'days_to_stockout',
    header: 'Jours avant rupture',
    cell: ({ row }) => <DaysToStockout days={row.original.days_to_stockout} />,
  }),
  col.accessor('reliability', {
    header: 'Fiabilité',
    cell: ({ row }) => <ReliabilityBadge reliability={row.original.reliability} />,
  }),
  col.accessor('n_items_at_risk', {
    header: 'Produits à risque',
    cell: ({ row }) => (
      <span
        className={
          row.original.n_items_at_risk > 0
            ? 'num font-semibold text-unreliable'
            : 'num text-muted-foreground'
        }
      >
        {row.original.n_items_at_risk}
      </span>
    ),
  }),
];

function StoreKpis({ summary }: { summary: StoreSummary }) {
  const depts = summary.depts;
  const atRisk = depts.filter((d) => d.n_items_at_risk > 0 || isAtRisk(d.days_to_stockout));
  const soon = depts.filter((d) => isAtRisk(d.days_to_stockout));
  const soonest = soon.length ? Math.min(...soon.map((d) => d.days_to_stockout as number)) : null;
  const itemsAtRisk = depts.reduce((a, d) => a + d.n_items_at_risk, 0);
  const onHand = depts.reduce((a, d) => a + d.on_hand, 0);
  const dMed = depts.reduce((a, d) => a + d.demand_median, 0);
  const dQ90 = depts.reduce((a, d) => a + d.demand_q90, 0);
  const stockUnknown = depts.some((d) => d.stock_known === false);
  return (
    <KpiCards
      className="@5xl/main:grid-cols-3"
      items={[
        {
          label: 'Rayons à risque',
          value: `${atRisk.length} / ${depts.length}`,
          hint: atRisk.length
            ? atRisk.map((d) => deptLabel(d.dept_id)).join(', ')
            : 'Aucun rayon à risque',
          sub: `${itemsAtRisk} produits en besoin`,
        },
        {
          label: 'Ruptures prévues < 14 j',
          value: soon.length,
          hint:
            soonest !== null
              ? `rayons, le premier dans ${soonest} jours`
              : 'aucune dans les 14 jours',
          sub: 'Stock simulé (M5 ne contient que des ventes)',
        },
        {
          label: 'Stock vs demande 28 j',
          value: !stockUnknown && dMed > 0 ? pct.format(onHand / dMed) : '—',
          hint: stockUnknown
            ? 'Stock et demande : pas encore fournis par l’API'
            : `${formatQty(onHand)} en stock pour ${formatQty(dMed)} prévus (médiane)`,
          sub: stockUnknown
            ? undefined
            : `${formatQty(dQ90)} au q90 → couverture ${dQ90 > 0 ? pct.format(onHand / dQ90) : '—'}`,
        },
      ]}
    />
  );
}

export function StoreView({ storeId }: { storeId: string }) {
  const router = useRouter();
  const { runId, hrefWithRun, error: runError, isLoading: runLoading } = useRunContext();
  const state = stateOfStore(storeId);
  const summary = useStoreSummary(runId, storeId);
  const stateGraph = useFlowGraph(runId, { state });

  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [actionId, setActionId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);

  const openDecision = (e: FlowEdge) => {
    setActionId(e.action_id);
    setPanelOpen(true);
  };

  const data = summary.data;
  const { incoming, outgoing, localGraph, flowDepts } = useMemo(() => {
    if (!data) return { incoming: [], outgoing: [], localGraph: null, flowDepts: [] as string[] };
    const keep = (e: FlowEdge) => deptFilter === 'all' || e.dept_id === deptFilter;
    const inc = data.incoming.filter(keep);
    const out = data.outgoing.filter(keep);
    const depts = Array.from(
      new Set([...data.incoming, ...data.outgoing].map((e) => e.dept_id)),
    ).sort();
    return {
      incoming: inc,
      outgoing: out,
      localGraph: buildStoreFlowGraph(data, [...inc, ...out], stateGraph.data),
      flowDepts: depts,
    };
  }, [data, deptFilter, stateGraph.data]);

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="num text-3xl font-semibold tracking-tight">Magasin {storeId}</h1>
        </div>
        <p className="text-muted-foreground">{storeLongLabel(storeId)}</p>
      </div>
    </div>
  );

  if (runError) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <ErrorState title="Impossible de charger l’exécution" error={runError} />
      </div>
    );
  }
  if (!runId && !runLoading) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <EmptyState
          title="Aucune exécution"
          description="Lancez une exécution pour voir les prévisions de ce magasin."
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {header}

      {summary.isLoading || !runId ? (
        <LoadingState label="Chargement du magasin…" rows={4} />
      ) : summary.error ? (
        <ErrorState
          title="Impossible de charger le magasin"
          error={summary.error}
          onRetry={() => summary.refetch()}
        />
      ) : !data ? null : (
        <>
          <StoreKpis summary={data} />

          <Card>
            <CardHeader>
              <CardTitle>Rayons</CardTitle>
              <CardDescription>Cliquez sur un rayon pour voir ses produits.</CardDescription>
            </CardHeader>
            <CardContent>
              {data.depts.length === 0 ? (
                <EmptyState
                  title="Aucun rayon"
                  description="La chaîne de prévision n’a pas encore produit de signaux."
                />
              ) : (
                <DataTable
                  data={data.depts}
                  columns={deptColumns}
                  getRowId={(d) => d.dept_id}
                  onRowClick={(d) =>
                    router.push(hrefWithRun(`/magasins/${storeId}/rayons/${d.dept_id}`))
                  }
                  pageSize={10}
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Flux du magasin</CardTitle>
              <CardDescription>
                Cliquez sur un flux pour l’approuver, le modifier ou le refuser.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">Rayon :</span>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  spacing={0}
                  value={deptFilter}
                  onValueChange={(v) => setDeptFilter(v || 'all')}
                  className="flex-wrap"
                >
                  <ToggleGroupItem value="all">Tous</ToggleGroupItem>
                  {flowDepts.map((d) => (
                    <ToggleGroupItem key={d} value={d}>
                      {deptLabel(d)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>

              {incoming.length + outgoing.length === 0 ? (
                <EmptyState
                  title="Aucun flux pour ce magasin"
                  description={
                    deptFilter === 'all'
                      ? 'Les agents n’ont proposé ni transfert ni commande concernant ce magasin pour l’instant.'
                      : `Aucun flux sur le rayon ${deptLabel(deptFilter)}.`
                  }
                />
              ) : (
                <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                  <div className="flex flex-col gap-2">
                    <FlowGraphLegend />
                    {localGraph && (
                      <FlowGraphView
                        graph={localGraph}
                        onEdgeClick={openDecision}
                        className="h-[460px]"
                      />
                    )}
                  </div>
                  <div className="flex flex-col gap-5">
                    <FlowList
                      title="Entrants"
                      direction="in"
                      edges={incoming}
                      onSelect={openDecision}
                    />
                    <FlowList
                      title="Sortants"
                      direction="out"
                      edges={outgoing}
                      onSelect={openDecision}
                    />
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <DecisionPanel actionId={actionId} open={panelOpen} onOpenChange={setPanelOpen} />
    </div>
  );
}
