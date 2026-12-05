'use client';

import { ArrowRightIcon, XIcon } from 'lucide-react';
import Link from 'next/link';

import { NODE_STATUS_LABELS } from '@/components/graph/flow-graph';
import { StateBadge } from '@/components/shared/badges';
import { formatQty } from '@/components/shared/qty-range';
import { Button } from '@/components/ui/button';
import type { FlowEdge, FlowNode } from '@/lib/types';

/** Small card shown under a store node: KPIs + link « Vue magasin ». */
export function StorePopover({
  node,
  edges,
  href,
  onClose,
}: {
  node: FlowNode;
  edges: FlowEdge[];
  href: string;
  onClose: () => void;
}) {
  const k = node.kpis;
  const incoming = edges.filter((e) => e.target === node.id).length;
  const outgoing = edges.filter((e) => e.source === node.id).length;
  return (
    <div className="w-64 rounded-lg border bg-popover p-3 text-popover-foreground shadow-xl">
      <div className="mb-2 flex items-center gap-2">
        <span className="num text-lg font-semibold">{node.label}</span>
        {node.state_id && <StateBadge state={node.state_id} />}
        <span className="text-xs text-muted-foreground">{NODE_STATUS_LABELS[node.status]}</span>
        <Button variant="ghost" size="icon-xs" className="ml-auto" onClick={onClose} aria-label="Fermer">
          <XIcon />
        </Button>
      </div>
      <dl className="num grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Stock simulé</dt>
        <dd className="text-right font-medium">{k.stock_known === false ? '—' : formatQty(k.on_hand)}</dd>
        <dt className="text-muted-foreground">Demande 28 j</dt>
        <dd className="text-right font-medium">
          {k.stock_known === false ? '—' : `${formatQty(k.demand_median)} · ${formatQty(k.demand_q90)}`}
        </dd>
        <dt className="text-muted-foreground">Rupture prévue</dt>
        <dd className="text-right font-medium">
          {k.days_to_stockout !== null ? `dans ${k.days_to_stockout} j` : '> 28 j'}
        </dd>
        <dt className="text-muted-foreground">Rayons en alerte</dt>
        <dd className="text-right font-medium">{k.n_alerts}</dd>
        <dt className="text-muted-foreground">Flux entrants / sortants</dt>
        <dd className="text-right font-medium">
          {incoming} / {outgoing}
        </dd>
      </dl>
      <p className="mt-1 text-[11px] text-muted-foreground">
        {k.stock_known === false ? 'Stock et demande : pas encore fournis par l’API' : 'Demande : médiane · q90'}
      </p>
      <Button asChild size="sm" className="mt-2 w-full">
        <Link href={href}>
          Vue magasin
          <ArrowRightIcon />
        </Link>
      </Button>
    </div>
  );
}
