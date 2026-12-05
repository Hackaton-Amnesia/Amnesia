// « Réseau logistique »: stores (circles sized by risk), state hubs, supplier; arrows = decisions.

import { formatQty } from '@/components/shared/qty-range';
import { agentLabel } from '@/components/agents/format';
import { STATE_LABELS, STORE_INFO, storeLongLabel } from '@/lib/constants';
import { itemName } from '@/lib/item-names';
import type { FlowNode, StoreId } from '@/lib/types';

import type { GraphSpec, SpecEdge, SpecNode } from './graph-types';
import { forceLayout, type ForceInput, type XY } from './layout';
import {
  NODE_STATUS_HEX,
  STATUS_HEX,
  STATUS_SHORT,
  frameStatus,
  matchesFilters,
  qtyLabel,
  type DecisionRec,
  type Filters,
  type ReplayFrame,
} from './model';

const HUB_R = 58;

function placeName(id: string): string {
  const info = STORE_INFO[id as StoreId];
  return info ? `${info.city} · ${info.name}` : id === 'supplier' ? 'Fournisseurs' : id;
}

/** « Transfert proposé par l'agent Texas — 310 Désodorisant … de Waco · X vers Austin · Y (420 pour couvrir le q90) — en attente de signature » */
export function decisionSentence(d: DecisionRec, status: keyof typeof STATUS_SHORT): string {
  const what = d.kind === 'transfer' ? 'Transfert proposé' : 'Commande fournisseur proposée';
  const route =
    d.kind === 'transfer'
      ? `de ${placeName(d.from)} vers ${placeName(d.to)}`
      : `pour ${placeName(d.to)}`;
  const state =
    status === 'pending'
      ? 'en attente de signature'
      : status === 'rejected'
        ? 'refusée par l’humain'
        : status === 'superseded'
          ? 'remplacée par une version révisée'
          : d.signed != null && d.signed !== d.qtyMed
            ? `signée pour ${formatQty(d.signed)}`
            : STATUS_SHORT[status];
  return `${what} par ${agentLabel(d.agent)} — ${formatQty(d.qtyMed)} ${itemName(d.item)} ${route} (${formatQty(
    d.qtyQ90,
  )} pour couvrir le q90) — ${state}`;
}
const SUPPLIER_R = 60;

/** 0..1: soonest stock-out (28 d horizon) and number of alerts. */
export function storeRisk(n: FlowNode): number {
  const k = n.kpis;
  const days = k.days_to_stockout !== null ? Math.max(0, (28 - k.days_to_stockout) / 28) : 0;
  const alerts = Math.min(k.n_alerts / 6, 1) * 0.7;
  return Math.min(1, Math.max(days, alerts));
}

export function storeRadius(n: FlowNode): number {
  return Math.round(38 + 30 * storeRisk(n));
}

function radiusOf(n: FlowNode): number {
  if (n.type === 'state_hub') return HUB_R;
  if (n.type === 'supplier') return SUPPLIER_R;
  return storeRadius(n);
}

/** Structure only (ids + transfer pairs): status / filter changes never move the nodes. */
export function networkLayoutKey(nodes: FlowNode[], decisions: DecisionRec[]): string {
  return `${nodes.map((n) => `${n.id}:${radiusOf(n)}`).join(',')}|${decisions
    .map((d) => `${d.from}>${d.to}`)
    .sort()
    .join(',')}`;
}

export function computeNetworkLayout(nodes: FlowNode[], decisions: DecisionRec[]): Map<string, XY> {
  const input: ForceInput[] = nodes.map((n) => ({
    id: n.id,
    r: radiusOf(n),
    group: n.type === 'supplier' ? null : (n.state_id ?? null),
    hub: n.type === 'state_hub',
  }));
  const links: { source: string; target: string; strength: number }[] = [];
  for (const n of nodes) {
    if (n.type === 'store' && n.state_id)
      links.push({ source: `hub_${n.state_id}`, target: n.id, strength: 0.7 });
  }
  for (const d of decisions)
    if (d.kind === 'transfer') links.push({ source: d.from, target: d.to, strength: 0.25 });
  return forceLayout(input, links);
}

export function buildNetwork(args: {
  flowNodes: FlowNode[];
  decisions: DecisionRec[];
  frame: ReplayFrame;
  filters: Filters;
  layout: Map<string, XY>;
}): GraphSpec {
  const { flowNodes, decisions, frame, filters, layout } = args;
  const visibleNodes = flowNodes.filter(
    (n) => filters.state === 'all' || n.type === 'supplier' || n.state_id === filters.state,
  );
  const ids = new Set(visibleNodes.map((n) => n.id));

  const shown = decisions
    .map((d) => ({ d, status: frameStatus(frame, d) }))
    .filter((x): x is { d: DecisionRec; status: NonNullable<typeof x.status> } => x.status !== null)
    .filter(
      ({ d, status }) => matchesFilters(d, status, filters) && ids.has(d.from) && ids.has(d.to),
    );

  const nodes: SpecNode[] = visibleNodes.map((n) => {
    const p = layout.get(n.id) ?? { x: 0, y: 0 };
    const r = radiusOf(n);
    if (n.type === 'supplier') {
      const nOrders = shown.filter((x) => x.d.kind === 'order').length;
      return {
        id: n.id,
        ...p,
        data: {
          entity: { type: 'supplier' },
          tooltip: 'Fournisseurs : commandes arbitrées par le superviseur',
          visual: {
            r,
            fill: '#0f172a',
            ring: '#334155',
            ringWidth: 2,
            icon: 'factory',
            textColor: '#fff',
            caption: 'Fournisseurs',
            sub: [`${nOrders} commande(s)`],
          },
        },
      };
    }
    if (n.type === 'state_hub') {
      const st = n.state_id ?? 'CA';
      return {
        id: n.id,
        ...p,
        data: {
          entity: { type: 'hub', state: st, flow: n },
          tooltip: `${STATE_LABELS[st]} : ${n.kpis.n_alerts} alerte(s)${
            n.kpis.days_to_stockout !== null
              ? `, première rupture dans ${n.kpis.days_to_stockout} j`
              : ''
          }`,
          visual: {
            r,
            fill: '#334155',
            ring: '#33415533',
            ringWidth: 2,
            text: st,
            textColor: '#fff',
            caption: STATE_LABELS[st],
            sub: [`${n.kpis.n_alerts} alerte(s)`],
          },
        },
      };
    }
    const k = n.kpis;
    const info = STORE_INFO[n.id as StoreId];
    const inner =
      k.days_to_stockout !== null
        ? { text: `${k.days_to_stockout} j`, small: 'rupture' }
        : k.n_alerts > 0
          ? { text: String(k.n_alerts), small: k.n_alerts > 1 ? 'alertes' : 'alerte' }
          : { text: 'OK', small: '' };
    return {
      id: n.id,
      ...p,
      data: {
        entity: { type: 'store', id: n.id, flow: n },
        tooltip: `${storeLongLabel(n.id)} — ${
          n.status === 'need' ? 'besoin' : n.status === 'surplus' ? 'excédent' : 'équilibré'
        }${k.days_to_stockout !== null ? `, rupture dans ${k.days_to_stockout} j` : ''}, ${k.n_alerts} alerte(s)`,
        visual: {
          r,
          fill: '#ffffff',
          ring: NODE_STATUS_HEX[n.status],
          ringWidth: n.status === 'ok' ? 1.5 : 3,
          text: inner.text,
          textSmall: inner.small,
          textColor:
            k.days_to_stockout !== null && k.days_to_stockout <= 14 ? '#b91c1c' : '#0f172a',
          caption: info ? `${info.city} · ${info.name}` : n.label,
          captionSmall: `${
            k.days_to_stockout !== null
              ? `rupture dans ${k.days_to_stockout} jour${k.days_to_stockout > 1 ? 's' : ''}`
              : n.status === 'surplus'
                ? 'excédent'
                : k.n_alerts > 0
                  ? `${k.n_alerts} alerte${k.n_alerts > 1 ? 's' : ''}`
                  : 'pas de risque'
          } · ${n.id}`,
        },
      },
    };
  });

  const maxQ = Math.max(1, ...decisions.map((d) => d.qtyQ90));
  const w = (q: number) => 1.5 + 4.5 * Math.sqrt(q / maxQ);
  const pairCount = new Map<string, number>();
  const edges: SpecEdge[] = [];

  for (const n of visibleNodes) {
    if (n.type === 'store' && n.state_id && ids.has(`hub_${n.state_id}`)) {
      edges.push({
        id: `link_${n.id}`,
        source: `hub_${n.state_id}`,
        target: n.id,
        data: {
          color: '#94a3b8',
          width: 2,
          opacity: 0.35,
          curvature: 0,
          arrow: false,
          special: 'structural',
        },
      });
    }
  }

  for (const { d, status } of shown) {
    const key = `${d.from}>${d.to}`;
    const idx = pairCount.get(key) ?? 0;
    pairCount.set(key, idx + 1);
    const color = STATUS_HEX[status];
    const rejected = status === 'rejected' || status === 'superseded';
    const signed =
      d.signed != null && status !== 'pending' && status !== 'rejected' ? d.signed : null;
    edges.push({
      id: `dec_${d.id}`,
      source: d.from,
      target: d.to,
      data: {
        color,
        width: rejected ? 2.5 : w(signed ?? d.qtyMed),
        band: rejected ? undefined : w(d.qtyQ90) + 5,
        dash: rejected ? '1 9' : d.reliability !== 'reliable' ? '12 8' : undefined,
        flowing: status === 'pending',
        opacity: status === 'superseded' ? 0.4 : rejected ? 0.5 : 1,
        curvature: (d.kind === 'order' ? 0.32 : 0.2) + 0.18 * idx,
        arrow: true,
        label:
          signed != null && signed !== d.qtyMed
            ? `${qtyLabel(d)} → ${formatQty(signed)}`
            : qtyLabel(d),
        agent: d.agent,
        sentence: decisionSentence(d, status),
        actionId: d.id,
        strike: rejected,
      },
    });
  }
  return { nodes, edges };
}
