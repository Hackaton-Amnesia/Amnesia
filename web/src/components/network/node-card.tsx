'use client';

// Mini card shown over the canvas when a node is clicked (store KPIs, agent cost, signal...).

import { ArrowRightIcon, ChevronDownIcon, ExternalLinkIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';

import { formatCost, formatDuration, formatInt } from '@/components/agents/format';
import { formatQty } from '@/components/shared/qty-range';
import { ReliabilityBadge } from '@/components/shared/badges';
import { ItemName, StoreName } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { STATE_LABELS, STORE_INFO, STORES_BY_STATE, SUPPLIER_NODE_ID } from '@/lib/constants';
import { itemName, withItemNames } from '@/lib/item-names';
import type { StoreId, TraceGraph } from '@/lib/types';

import type { NodeEntity } from './graph-types';
import { AgentBadge } from './inspector';
import { STATUS_HEX, STATUS_SHORT, routeLabel, type DecisionRec } from './model';

function Kpi({ label, value, tone }: { label: string; value: string; tone?: 'bad' }) {
  return (
    <div className="flex flex-col rounded-md border bg-background px-2.5 py-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span
        className={
          tone === 'bad' ? 'num text-xl font-bold text-unreliable' : 'num text-xl font-bold'
        }
      >
        {value}
      </span>
    </div>
  );
}

function shortItem(id: string): string {
  return itemName(id).replace(/\s+\d[\d.,]*\s*\S+$/, '');
}

function shortPlace(id: string): string {
  if (id === SUPPLIER_NODE_ID) return 'Fournisseurs';
  return STORE_INFO[id as StoreId]?.city ?? id;
}

function DecisionRow({ d, onDecision }: { d: DecisionRec; onDecision: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-md hover:bg-muted/60">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onDecision(d.id)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1.5 py-1 text-left text-sm"
        >
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: STATUS_HEX[d.status] }}
          />
          <span className="min-w-0 flex-1 truncate">
            {shortItem(d.item)} · {shortPlace(d.from)} → {shortPlace(d.to)} ·{' '}
            <span className="num font-semibold">{formatQty(d.qtyMed)}</span>
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">{STATUS_SHORT[d.status]}</span>
        </button>
        <button
          type="button"
          aria-label={open ? 'Masquer le détail' : 'Afficher le détail'}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="shrink-0 cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <ChevronDownIcon
            className={
              open ? 'size-4 rotate-180 transition-transform' : 'size-4 transition-transform'
            }
          />
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-1 px-6 pb-2 text-xs text-muted-foreground">
          <span>
            {d.kind === 'transfer' ? 'Transfert' : 'Commande fournisseur'} ·{' '}
            <ItemName id={d.item} />
          </span>
          <span>{routeLabel(d)}</span>
          <span className="num">
            médiane {formatQty(d.qtyMed)} · q90 {formatQty(d.qtyQ90)}
          </span>
          <AgentBadge agent={d.agent} size="sm" />
        </div>
      )}
    </li>
  );
}

function DecisionList({
  list,
  onDecision,
}: {
  list: DecisionRec[];
  onDecision: (id: string) => void;
}) {
  if (!list.length) return <p className="text-sm text-muted-foreground">Aucune décision.</p>;
  return (
    <ul className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
      {list.map((d) => (
        <DecisionRow key={d.id} d={d} onDecision={onDecision} />
      ))}
    </ul>
  );
}

export function NodeCard({
  entity,
  decisions,
  trace,
  hrefWithRun,
  onDecision,
  onClose,
}: {
  entity: NodeEntity;
  decisions: DecisionRec[];
  trace: TraceGraph | undefined;
  hrefWithRun: (path: string) => string;
  onDecision: (id: string) => void;
  onClose: () => void;
}) {
  let title: ReactNode = null;
  let body: ReactNode = null;

  if (entity.type === 'store') {
    const k = entity.flow.kpis;
    const related = decisions.filter((d) => d.from === entity.id || d.to === entity.id);
    title = <StoreName id={entity.id} />;
    body = (
      <>
        <div className="grid grid-cols-2 gap-2">
          <Kpi
            label="Rupture prévue"
            value={k.days_to_stockout !== null ? `${k.days_to_stockout} j` : '> 28 j'}
            tone={k.days_to_stockout !== null && k.days_to_stockout <= 14 ? 'bad' : undefined}
          />
          <Kpi label="Alertes" value={formatInt(k.n_alerts)} />
          {k.stock_known !== false && (
            <>
              <Kpi label="Stock simulé" value={formatQty(k.on_hand)} />
              <Kpi
                label="Demande 28 j"
                value={`${formatQty(k.demand_median)} · ${formatQty(k.demand_q90)}`}
              />
            </>
          )}
        </div>
        {k.stock_known === false && (
          <p className="text-xs text-muted-foreground">
            Stock et demande : pas encore fournis par l’API.
          </p>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">
            Décisions ({related.filter((d) => d.to === entity.id).length} entrantes,{' '}
            {related.filter((d) => d.from === entity.id).length} sortantes)
          </span>
          <DecisionList list={related} onDecision={onDecision} />
        </div>
        <Button asChild size="sm" className="self-start">
          <Link href={hrefWithRun(`/magasins/${entity.id}`)}>
            Ouvrir la fiche magasin <ArrowRightIcon />
          </Link>
        </Button>
      </>
    );
  } else if (entity.type === 'hub') {
    const st = entity.state;
    title = STATE_LABELS[st];
    body = (
      <>
        <div className="grid grid-cols-2 gap-2">
          <Kpi label="Magasins" value={String(STORES_BY_STATE[st].length)} />
          <Kpi label="Alertes" value={formatInt(entity.flow.kpis.n_alerts)} />
        </div>
        <DecisionList list={decisions.filter((d) => d.state === st)} onDecision={onDecision} />
      </>
    );
  } else if (entity.type === 'supplier') {
    title = 'Fournisseurs';
    body = (
      <>
        <p className="text-sm text-muted-foreground">
          Commandes fournisseur proposées par le superviseur, signées par l’humain n°2.
        </p>
        <DecisionList list={decisions.filter((d) => d.kind === 'order')} onDecision={onDecision} />
      </>
    );
  } else if (entity.type === 'agent') {
    const s = entity.stats;
    const obs = trace?.nodes.filter((n) => n.agent === entity.agent) ?? [];
    title = <AgentBadge agent={entity.agent} />;
    body = (
      <>
        <div className="grid grid-cols-3 gap-2">
          <Kpi label="Tokens" value={s ? formatInt(s.tokens_in + s.tokens_out) : '—'} />
          <Kpi label="Coût" value={s ? formatCost(s.cost_usd) : '—'} />
          <Kpi label="Durée" value={s ? formatDuration(s.duration_ms) : '—'} />
        </div>
        {s?.model && <p className="text-xs text-muted-foreground">Modèle : {s.model}</p>}
        {s?.summary && <p className="line-clamp-4 text-sm">{withItemNames(s.summary)}</p>}
        <span className="text-sm font-medium">Décisions proposées</span>
        <DecisionList
          list={decisions.filter((d) => d.agent === entity.agent)}
          onDecision={onDecision}
        />
        {obs[0]?.langfuse_url && (
          <a
            href={obs[0].langfuse_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sm text-primary underline-offset-2 hover:underline"
          >
            Trace Langfuse ({obs.length} observation{obs.length > 1 ? 's' : ''}){' '}
            <ExternalLinkIcon className="size-3.5" />
          </a>
        )}
      </>
    );
  } else if (entity.type === 'signal') {
    const s = entity.signal;
    title = `Signal · ${STATE_LABELS[s.state]}`;
    body = (
      <>
        <p className="text-base font-medium">{withItemNames(s.message)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <ReliabilityBadge reliability={s.reliability} />
          {s.stores.map((id) => (
            <StoreName key={id} id={id} variant="short" className="text-sm" />
          ))}
        </div>
      </>
    );
  } else if (entity.type === 'step') {
    title = entity.title;
    body = (
      <ul className="flex flex-col gap-1 text-sm">
        {entity.lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
    );
  } else {
    return null;
  }

  return (
    <div className="nodrag nopan flex w-[340px] flex-col gap-3 rounded-lg border bg-card/95 p-3 shadow-xl backdrop-blur">
      <div className="flex items-start justify-between gap-2">
        <span className="text-lg font-semibold">{title}</span>
        <Button size="icon-sm" variant="ghost" onClick={onClose} aria-label="Fermer">
          <XIcon />
        </Button>
      </div>
      {body}
    </div>
  );
}
