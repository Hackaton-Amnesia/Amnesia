'use client';

// Right side panel of /carte: agent decisions grouped by agent, pending first, with filters.

import { ArrowRightLeftIcon, ChevronDownIcon, FilterXIcon, TruckIcon } from 'lucide-react';
import { useMemo, useState } from 'react';

import { shortItemName } from '@/components/decisions';
import { edgeSentence } from '@/components/graph/flow-graph';
import { withStoreNames } from '@/components/shared/store-name';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { itemLabel, itemName, withItemNames } from '@/lib/item-names';

import { ActionStatusBadge } from '@/components/shared/badges';
import { formatQty } from '@/components/shared/qty-range';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { CAT_LABELS, RELIABILITY_LABELS, STORE_INFO, storeLabel } from '@/lib/constants';
import { DC_GEO } from '@/lib/geo';
import type { ActionKind, ActionStatus, CatId, StoreId } from '@/lib/types';
import { cn } from '@/lib/utils';

import { AgentBadge } from '@/components/decision-inspector';
import { agentRank, agentShortLabel, ROUTE_COLORS, type MapRoute } from './routes';

export type StatusFilter = 'all' | 'pending' | 'approved' | 'rejected' | 'superseded';

export interface MapFilters {
  agent: string; // 'all' or proposed_by
  kind: 'all' | ActionKind;
  status: StatusFilter;
  cat: string; // 'all' or cat_id
}

export const DEFAULT_FILTERS: MapFilters = {
  agent: 'all',
  kind: 'all',
  status: 'all',
  cat: 'all',
};

export function matchesFilters(r: MapRoute, f: MapFilters): boolean {
  const e = r.edge;
  if (f.agent !== 'all' && e.proposed_by !== f.agent) return false;
  if (f.kind !== 'all' && e.kind !== f.kind) return false;
  if (f.cat !== 'all' && e.cat_id !== f.cat) return false;
  if (f.status === 'pending' && e.status !== 'pending') return false;
  if (f.status === 'approved' && e.status !== 'approved' && e.status !== 'executed_sandbox')
    return false;
  if (f.status === 'rejected' && e.status !== 'rejected') return false;
  if (f.status === 'superseded' && e.status !== 'superseded') return false;
  return true;
}

const STATUS_RANK: Record<ActionStatus, number> = {
  pending: 0,
  approved: 1,
  executed_sandbox: 1,
  rejected: 2,
  superseded: 3,
};

export function DecisionsPanel({
  routes,
  allRoutes,
  filters,
  onFiltersChange,
  selectedActionId,
  onSelect,
}: {
  /** Routes shown on the map (filtered, replay-revealed). */
  routes: MapRoute[];
  /** Every route of the run (filter options). */
  allRoutes: MapRoute[];
  filters: MapFilters;
  onFiltersChange: (f: MapFilters) => void;
  selectedActionId: string | null;
  onSelect: (actionId: string) => void;
}) {
  const agents = useMemo(
    () =>
      [...new Set(allRoutes.map((r) => r.edge.proposed_by))].sort(
        (a, b) => agentRank(a) - agentRank(b),
      ),
    [allRoutes],
  );
  const cats = useMemo(() => [...new Set(allRoutes.map((r) => r.edge.cat_id))].sort(), [allRoutes]);

  const groups = useMemo(() => {
    const by = new Map<string, MapRoute[]>();
    for (const r of routes) {
      const list = by.get(r.edge.proposed_by) ?? [];
      list.push(r);
      by.set(r.edge.proposed_by, list);
    }
    return [...by.entries()]
      .sort(([a], [b]) => agentRank(a) - agentRank(b))
      .map(([agent, list]) => ({
        agent,
        list: [...list].sort(
          (a, b) => STATUS_RANK[a.edge.status] - STATUS_RANK[b.edge.status] || a.order - b.order,
        ),
      }));
  }, [routes]);

  const filtered = JSON.stringify(filters) !== JSON.stringify(DEFAULT_FILTERS);
  const set = <K extends keyof MapFilters>(k: K, v: MapFilters[K]) =>
    onFiltersChange({ ...filters, [k]: v });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="grid grid-cols-2 gap-2 border-b p-3">
        <FilterSelect
          label="Agent"
          value={filters.agent}
          onChange={(v) => set('agent', v)}
          options={[
            { value: 'all', label: 'Tous les agents' },
            ...agents.map((a) => ({ value: a, label: agentShortLabel(a) })),
          ]}
        />
        <FilterSelect
          label="Type"
          value={filters.kind}
          onChange={(v) => set('kind', v as MapFilters['kind'])}
          options={[
            { value: 'all', label: 'Tous les types' },
            { value: 'transfer', label: 'Transferts' },
            { value: 'order', label: 'Commandes' },
          ]}
        />
        <FilterSelect
          label="Statut"
          value={filters.status}
          onChange={(v) => set('status', v as StatusFilter)}
          options={[
            { value: 'all', label: 'Tous les statuts' },
            { value: 'pending', label: 'En attente' },
            { value: 'approved', label: 'Approuvées' },
            { value: 'rejected', label: 'Refusées' },
            { value: 'superseded', label: 'Remplacées' },
          ]}
        />
        <FilterSelect
          label="Catégorie"
          value={filters.cat}
          onChange={(v) => set('cat', v)}
          options={[
            { value: 'all', label: 'Toutes catégories' },
            ...cats.map((c) => ({
              value: c,
              label: CAT_LABELS[c as CatId] ?? c,
            })),
          ]}
        />
        {filtered && (
          <Button
            variant="ghost"
            size="xs"
            className="col-span-2 justify-self-start"
            onClick={() => onFiltersChange(DEFAULT_FILTERS)}
          >
            <FilterXIcon /> Réinitialiser les filtres
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            {allRoutes.length === 0
              ? 'Aucune décision d’agent pour l’instant.'
              : 'Aucune décision ne correspond aux filtres.'}
          </p>
        ) : (
          groups.map(({ agent, list }) => {
            const pending = list.filter((r) => r.edge.status === 'pending').length;
            return (
              <section key={agent} className="border-b last:border-b-0">
                <header className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-background/95 px-3 py-2 backdrop-blur">
                  <AgentBadge agent={agent} size="sm" />
                  <span className="text-xs text-muted-foreground">
                    {list.length} décision{list.length > 1 ? 's' : ''}
                    {pending > 0 && <b className="text-primary"> · {pending} en attente</b>}
                  </span>
                </header>
                <ul className="flex flex-col gap-1 px-2 pb-2">
                  {list.map((r) => (
                    <DecisionRow
                      key={r.action_id}
                      route={r}
                      selected={r.action_id === selectedActionId}
                      onClick={() => onSelect(r.action_id)}
                    />
                  ))}
                </ul>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}

function DecisionRow({
  route,
  selected,
  onClick,
}: {
  route: MapRoute;
  selected: boolean;
  onClick: () => void;
}) {
  const e = route.edge;
  const [open, setOpen] = useState(false);
  const Icon = e.kind === 'transfer' ? ArrowRightLeftIcon : TruckIcon;
  const fromShort = e.kind === 'transfer' ? storeCityName(e.source) : DC_GEO[route.state].name;
  const fromLong = e.kind === 'transfer' ? storeLabel(e.source) : DC_GEO[route.state].name;
  return (
    <li>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div
          className={cn(
            'flex items-center gap-1 rounded-md border border-transparent transition-colors hover:bg-muted',
            selected && 'border-primary bg-primary/5',
          )}
        >
          <button
            type="button"
            onClick={onClick}
            title={edgeSentence(e)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: ROUTE_COLORS[e.status] }}
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium" title={itemLabel(e.item_id)}>
                {shortItemName(e.item_id)}
              </span>
              <span className="text-muted-foreground">
                {' '}
                · {fromShort} → {storeCityName(e.target)} ·{' '}
              </span>
              <span className="num font-semibold">{formatQty(e.qty_median)}</span>
            </span>
            <ActionStatusBadge status={e.status} className="shrink-0" />
          </button>
          <CollapsibleTrigger
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
            aria-label="Détails"
          >
            <ChevronDownIcon className={cn('size-4 transition-transform', open && 'rotate-180')} />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent className="flex flex-col gap-1 px-6 pb-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-2">
            <AgentBadge agent={e.proposed_by} size="sm" />
            <Icon className="size-3.5" />
            {e.kind === 'transfer' ? 'Transfert' : 'Commande fournisseur'}
          </span>
          <span>
            {fromLong} → {storeLabel(e.target)}
          </span>
          <span>
            {itemName(e.item_id)} <span className="num">({e.item_id})</span>
          </span>
          <span className="num">
            {formatQty(e.qty_median)} à la médiane · {formatQty(e.qty_q90)} au q90
            {e.reliability !== 'reliable' && ` · prévision ${RELIABILITY_LABELS[e.reliability]}`}
          </span>
          {e.reason && <span>{withItemNames(withStoreNames(e.reason))}</span>}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/** « Austin » — just the city, for one-line rows. */
function storeCityName(id: string): string {
  return STORE_INFO[id as StoreId]?.city ?? id;
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-full" aria-label={label}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent className="z-[1100]">
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
