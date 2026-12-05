// Pure builders: turn an action + the run data the UI already has into a DecisionStory.
// Nothing here fetches; every missing piece is reported as such, never invented.

import { formatDuration } from '@/components/agents/format';
import { computeBacktestMetrics } from '@/components/charts/backtest-metrics';
import { shortItemName, shortStore } from '@/components/decisions/decision-card';
import { decidedQty, serviceLevel } from '@/components/decisions/decision-utils';
import { formatQty } from '@/components/shared/qty-range';
import {
  ACTION_STATUS_LABELS,
  RELIABILITY_LABELS,
  catOfDept,
  deptOfItem,
  stateOfStore,
  storeLabel,
  storeName,
} from '@/lib/constants';
import type { Action, DeptItem, ForecastResponse, Run, TraceGraph, TraceNode } from '@/lib/types';

import type { Alternative, HumanDecision, PolicyCheck, StoryFact, StoryStep } from './types';
import { itemLabel, withItemNames } from '@/lib/item-names';

export const NOT_SERVED = 'non fourni par l’API';
export const RELIABILITY_RULE =
  'Règle (calculée dans le code) : fiable si MASE < 1 face au naïf saisonnier ET couverture q10–q90 entre 70 et 90 % ; une seule condition → à surveiller ; aucune → pas fiable.';

const dec2 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct0 = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 0 });
const q = (n: number) => formatQty(n);
/** « Austin · Mueller (TX_3) » */
const L = (id: string) => storeLabel(id);

/** Per-store lookup of the action's item (dept items of each store of the state). */
export interface StoreItemLookup {
  loading: boolean;
  error: boolean;
  /** undefined when the store has no row for this item. */
  item?: DeptItem;
}

export interface StoryInputs {
  action: Action;
  run: Run | undefined;
  trace: { data?: TraceGraph; loading: boolean; error: boolean };
  forecast: { data?: ForecastResponse; loading: boolean; error: boolean };
  items: Record<string, StoreItemLookup>;
}

// ---------------------------------------------------------------------------
// Action accessors robust to unknown kinds (e.g. future `delist_item`)
// ---------------------------------------------------------------------------

/** Kind as received at runtime (the type only knows transfer | order). */
export function rawKind(a: Action): string {
  return String(a.kind);
}

/** Store receiving the goods (transfer: to_store, others: store_id). */
export function targetStore(a: Action): string {
  const p = a.payload as unknown as Record<string, unknown>;
  return String(p.to_store ?? p.store_id ?? '');
}

export function sourceStore(a: Action): string | null {
  return a.kind === 'transfer' ? a.payload.from_store : null;
}

export function itemCat(a: Action): string {
  return a.cat_id ?? catOfDept(deptOfItem(a.payload.item_id));
}

export function seriesIdOf(a: Action): string {
  return a.series_id || `${a.payload.item_id}_${targetStore(a)}`;
}

function stockKnown(i: DeptItem | undefined): i is DeptItem {
  return !!i && i.stock_known !== false;
}

/** on hand − 28-day median demand, null if stock is not served. */
export function surplusOf(i: DeptItem | undefined): number | null {
  return stockKnown(i) ? i.on_hand - i.demand_median : null;
}

// ---------------------------------------------------------------------------
// Headline
// ---------------------------------------------------------------------------

export function buildHeadline(a: Action): string {
  const p = a.payload;
  const sl = serviceLevel(a);
  const qty = sl
    ? `${q(p.qty_median)} unités (${q(p.qty_q90)} au q90, ${q(sl.qty)} à ${sl.pct} % de service)`
    : `${q(p.qty_median)} unités (${q(p.qty_q90)} au q90)`;
  if (a.kind === 'transfer')
    return `Transférer ${qty} de ${itemLabel(p.item_id)} de ${L(a.payload.from_store)} vers ${L(a.payload.to_store)}`;
  if (a.kind === 'order')
    return `Commander ${qty} de ${itemLabel(p.item_id)} pour ${L(a.payload.store_id)}`;
  const kind = rawKind(a);
  if (kind === 'delist_item')
    return `Retirer ${itemLabel(p.item_id)} du rayon de ${targetStore(a) ? L(targetStore(a)) : '—'}`;
  return `Action « ${kind} » sur ${itemLabel(p.item_id)}${targetStore(a) ? ` (${L(targetStore(a))})` : ''}`;
}

/** « Transférer 60 Boussole · Bakersfield → Sacramento » : one short line, full labels in buildHeadline. */
export function buildShortHeadline(a: Action): string {
  const p = a.payload;
  const qty = q(decidedQty(a) ?? p.qty_median);
  const name = shortItemName(p.item_id);
  if (a.kind === 'transfer')
    return `Transférer ${qty} ${name} · ${shortStore(a.payload.from_store)} → ${shortStore(a.payload.to_store)}`;
  if (a.kind === 'order') return `Commander ${qty} ${name} · ${shortStore(a.payload.store_id)}`;
  const kind = rawKind(a);
  const t = targetStore(a);
  if (kind === 'delist_item') return `Retirer ${name}${t ? ` · ${shortStore(t)}` : ''}`;
  return `Action « ${kind} » · ${name}${t ? ` · ${shortStore(t)}` : ''}`;
}

export interface KeyFacts {
  /** At most 3 numbers with short labels. */
  facts: StoryFact[];
  /** Days before stockout at the receiving store, null if unknown. */
  stockoutDays: number | null;
  /** « MASE 0,97 · couverture 78 % », null if no metric is served. */
  metrics: string | null;
}

/** The few numbers shown above the fold of the inspector. */
export function buildKeyFacts(inp: StoryInputs): KeyFacts {
  const a = inp.action;
  const target = targetStore(a);
  const source = sourceStore(a);
  const row = inp.items[target]?.item;
  const days = daysToStockout(inp, target);
  const facts: StoryFact[] = [];
  if (stockKnown(row)) {
    facts.push(
      { label: `Stock ${shortStore(target)}`, value: q(row.on_hand), tone: 'bad' },
      { label: 'Besoin 28 j', value: `${q(row.demand_median)} (q90 ${q(row.demand_q90)})` },
    );
  }
  if (source) {
    const s = surplusOf(inp.items[source]?.item);
    if (s !== null)
      facts.push({
        label: `Excédent ${shortStore(source)}`,
        value: q(s),
        tone: s > 0 ? 'good' : 'bad',
      });
  } else if (days !== null) {
    facts.push({ label: 'Délai avant rupture', value: `${days} j`, tone: 'bad' });
  }
  const m = inp.forecast.data ? computeBacktestMetrics(inp.forecast.data) : null;
  const bt = inp.run?.backtest ?? null;
  const mase = m?.mase ?? bt?.mase ?? null;
  const metrics = [
    mase != null && `MASE ${dec2.format(mase)}`,
    bt && `couverture ${pct0.format(bt.coverage_80).replace(/\u00a0|\u202f/g, ' ')}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return { facts: facts.slice(0, 3), stockoutDays: days, metrics: metrics || null };
}

// ---------------------------------------------------------------------------
// Evidence chain
// ---------------------------------------------------------------------------

/** Numbers the agent quotes in its reason (« MASE 0,71, couverture 81 % »), to cross-check. */
export function citedMetrics(reason: string): { mase?: string; coverage?: string } {
  const mase = /MASE\s*(?:de\s*)?(\d+(?:[.,]\d+)?)/i.exec(reason)?.[1];
  const coverage = /couverture[^\d%]{0,30}(\d+(?:[.,]\d+)?)\s*%/i.exec(reason)?.[1];
  return { mase, coverage };
}

function daysToStockout(inp: StoryInputs, store: string): number | null {
  const item = inp.action.payload.item_id;
  const row = inp.items[store]?.item;
  if (row?.days_to_stockout != null) return row.days_to_stockout;
  const alert = inp.run?.stockout_alerts?.find((x) => x.store_id === store && x.item_id === item);
  if (alert) return alert.days_to_stockout;
  const st = inp.run?.states[stateOfStore(store)];
  const sa = st?.alerts.find((x) => x.store_id === store && x.item_id === item);
  return sa?.days_to_stockout ?? null;
}

function signalStep(inp: StoryInputs): StoryStep {
  const a = inp.action;
  const target = targetStore(a);
  const source = sourceStore(a);
  const lookup = inp.items[target];
  const row = lookup?.item;
  const days = daysToStockout(inp, target);
  const facts: StoryFact[] = [];
  if (stockKnown(row)) {
    facts.push(
      { label: `Stock ${storeName(target)}`, value: q(row.on_hand), tone: 'bad' },
      { label: 'Demande 28 j (médiane)', value: q(row.demand_median) },
      { label: 'Demande 28 j (q90)', value: q(row.demand_q90) },
    );
  }
  if (source) {
    const s = surplusOf(inp.items[source]?.item);
    if (s !== null)
      facts.push({
        label: `Excédent ${storeName(source)}`,
        value: q(s),
        tone: s > 0 ? 'good' : 'bad',
      });
  }
  const title =
    days !== null
      ? `${L(target)} tombe en rupture dans ${days} jour${days > 1 ? 's' : ''} sur ${itemLabel(a.payload.item_id)}`
      : `${L(target)} signalé en besoin sur ${itemLabel(a.payload.item_id)}`;
  const loading = !!lookup?.loading && days === null;
  return {
    id: 'signal',
    kind: 'signal',
    title,
    detail: stockKnown(row)
      ? 'Signal écrit par la chaîne de prévision : demande prévue contre stock (stock simulé, M5 n’a que des ventes).'
      : `Stock et demande du magasin : ${NOT_SERVED}.`,
    facts,
    status: loading ? 'loading' : days === null && !stockKnown(row) ? 'missing' : 'ok',
  };
}

function horizonSums(f: ForecastResponse): { median: number; q90: number; days: number } {
  let median = 0;
  let q90 = 0;
  let days = 0;
  f.ts.forEach((_, i) => {
    if (f.history[i] !== null && f.history[i] !== undefined) return;
    median += f.median[i] ?? 0;
    q90 += f.q90[i] ?? 0;
    days++;
  });
  return { median, q90, days };
}

function forecastStep(inp: StoryInputs, stub: boolean): StoryStep {
  const seriesId = seriesIdOf(inp.action);
  const { data, loading, error } = inp.forecast;
  if (!data) {
    return {
      id: 'forecast',
      kind: 'forecast',
      title: 'Prévision Timestral (28 jours)',
      detail: loading
        ? 'Chargement de la courbe…'
        : error
          ? `Courbe de prévision : ${NOT_SERVED}.`
          : undefined,
      status: loading ? 'loading' : 'missing',
      seriesId,
    };
  }
  const s = horizonSums(data);
  return {
    id: 'forecast',
    kind: 'forecast',
    title: `Prévision Timestral : ${q(s.median)} unités sur ${s.days} jours à la médiane`,
    detail: `Série ${seriesId} · quantité citée depuis ${inp.action.payload.forecast_id || 'une prévision sans identifiant'}.`,
    facts: [
      { label: `Médiane ${s.days} j`, value: q(s.median) },
      { label: `q90 ${s.days} j`, value: q(s.q90) },
    ],
    status: stub ? 'stub' : 'ok',
    seriesId,
  };
}

function backtestStep(inp: StoryInputs, stub: boolean): StoryStep {
  const rel = inp.action.payload.reliability;
  const m = inp.forecast.data ? computeBacktestMetrics(inp.forecast.data) : null;
  const bt = inp.run?.backtest ?? null;
  const facts: StoryFact[] = [];
  if (m?.mase != null)
    facts.push({
      label: 'MASE de la série',
      value: dec2.format(m.mase),
      tone: m.mase < 1 ? 'good' : 'bad',
    });
  if (bt) {
    facts.push({
      label: 'MASE (toutes séries)',
      value: dec2.format(bt.mase),
      tone: bt.mase < 1 ? 'good' : 'bad',
    });
    const covOk = bt.coverage_80 >= 0.7 && bt.coverage_80 <= 0.9;
    facts.push({
      label: 'Couverture q10–q90',
      value: pct0.format(bt.coverage_80),
      tone: covOk ? 'good' : 'bad',
    });
  }
  const cited = citedMetrics(inp.action.payload.reason);
  const citedText = [
    cited.mase && `MASE ${cited.mase}`,
    cited.coverage && `couverture ${cited.coverage} %`,
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    id: 'backtest',
    kind: 'backtest',
    title: `Backtest sur 28 jours cachés : prévision ${RELIABILITY_LABELS[rel]}`,
    detail: `${citedText ? `L’agent cite : ${citedText}. ` : ''}${RELIABILITY_RULE}${
      !m && !bt ? ` Métriques : ${NOT_SERVED}.` : ''
    }`,
    facts,
    status: stub ? 'stub' : rel === 'reliable' ? 'ok' : rel === 'watch' ? 'warn' : 'error',
  };
}

const PROPOSE = /^propose_(transfer|order|\w+)\((.*)\)$/;

function isProposalFor(n: TraceNode, a: Action): boolean {
  const m = PROPOSE.exec(n.name);
  return !!m && m[2].includes(a.payload.item_id);
}

function agentSteps(inp: StoryInputs, stub: boolean): StoryStep[] {
  const a = inp.action;
  const agent = a.payload.proposed_by;
  const { data, loading, error } = inp.trace;
  const proposalFallback: StoryStep = {
    id: 'proposal',
    kind: 'proposal',
    title: `Propose : ${buildHeadline(a).replace(/^\w/, (c) => c.toLowerCase())}`,
    detail: withItemNames(a.payload.reason),
    agent,
    status: stub ? 'stub' : 'ok',
  };
  if (!data) {
    return [
      {
        id: 'trace',
        kind: 'generation',
        title: loading
          ? 'Lecture de la trace de l’agent…'
          : `Appels d’outils de l’agent : ${NOT_SERVED}.`,
        agent,
        status: loading ? 'loading' : error ? 'missing' : 'missing',
      },
      proposalFallback,
    ];
  }
  const parents = new Set(data.nodes.map((n) => n.parent_id).filter(Boolean));
  const own = data.nodes.filter(
    (n) => n.agent === agent && !(n.type === 'span' && parents.has(n.id)), // drop the agent's container span
  );
  const otherProposals = own.filter((n) => PROPOSE.test(n.name) && !isProposalFor(n, a)).length;
  const mine = own.find((n) => isProposalFor(n, a));
  const steps: StoryStep[] = own
    .filter((n) => n !== mine && !PROPOSE.test(n.name))
    .map((n) => ({
      id: n.id,
      kind: n.type === 'generation' ? 'generation' : 'tool',
      title: n.name,
      agent,
      model: n.model,
      latencyMs: n.latency_ms,
      tokensIn: n.tokens_in,
      tokensOut: n.tokens_out,
      url: n.langfuse_url || undefined,
      status: n.status === 'error' ? 'error' : stub ? 'stub' : 'ok',
      detail:
        n.type === 'generation'
          ? undefined
          : n.type === 'event'
            ? 'événement'
            : `outil · ${formatDuration(n.latency_ms)}`,
    }));
  if (steps.length === 0) {
    steps.push({
      id: 'trace-empty',
      kind: 'generation',
      title: `Aucun appel tracé pour cet agent (${NOT_SERVED}).`,
      agent,
      status: 'missing',
    });
  }
  const proposal: StoryStep = {
    ...proposalFallback,
    id: mine?.id ?? 'proposal',
    latencyMs: mine?.latency_ms,
    url: mine?.langfuse_url || undefined,
    title: mine ? `${mine.name} → action ${a.action_id}` : proposalFallback.title,
    detail: `${withItemNames(a.payload.reason)}${otherProposals ? ` (et ${otherProposals} autre${otherProposals > 1 ? 's' : ''} proposition${otherProposals > 1 ? 's' : ''} dans le même appel)` : ''}`,
  };
  return [...steps, proposal];
}

function humanStep(
  a: Action,
  run: Run | undefined,
  h: HumanDecision | null,
  trace?: TraceGraph,
): StoryStep {
  if (h) {
    return {
      id: 'human',
      kind: 'human',
      title: `${ACTION_STATUS_LABELS[a.status]}${h.by ? ` par ${h.by}` : ''}${h.qty ? ` · ${q(h.qty)} unités` : ''}`,
      detail:
        a.status === 'rejected'
          ? 'Rien n’est exécuté.'
          : 'Exécutée dans le bac à sable : aucun stock réel touché.',
      agent: 'human',
      status: a.status === 'rejected' ? 'error' : 'ok',
    };
  }
  // Real API: the human checkpoint shows up as a timeline step (agent 'human') in the trace.
  const waiting = [...(trace?.nodes ?? [])].reverse().find((n) => n.agent === 'human');
  return {
    id: 'human',
    kind: 'human',
    title: 'En attente de la signature humaine',
    detail:
      waiting && run
        ? `Point d’arrêt « ${waiting.name} » ouvert depuis ${formatDuration(waiting.latency_ms)}.`
        : 'L’agent ne peut que proposer : rien ne part sans validation.',
    agent: 'human',
    status: 'warn',
  };
}

export function buildSteps(inp: StoryInputs, h: HumanDecision | null): StoryStep[] {
  const stages = inp.run?.stages;
  const fcStub = stages?.forecast === 'stub';
  const agStub = stages?.agents === 'stub';
  return [
    signalStep(inp),
    forecastStep(inp, fcStub),
    backtestStep(inp, fcStub),
    ...agentSteps(inp, agStub),
    humanStep(inp.action, inp.run, h, inp.trace.data),
  ];
}

// ---------------------------------------------------------------------------
// Policy checks (AGENTS.md §2 business rules + §4 agent rules), computed in code
// ---------------------------------------------------------------------------

const FIRST_NECESSITY_CATS = new Set(['FOODS']);

export function buildChecks(inp: StoryInputs): PolicyCheck[] {
  const a = inp.action;
  const p = a.payload;
  const kind = rawKind(a);
  const cat = itemCat(a);
  const checks: PolicyCheck[] = [];

  if (kind !== 'transfer' && kind !== 'order' && kind !== 'delist_item') {
    checks.push({
      id: 'kind',
      label: 'Type d’action connu',
      status: 'unknown',
      detail: `Type « ${kind} » inconnu de l’interface : seules les règles générales sont vérifiées.`,
    });
  }

  if (a.kind === 'transfer') {
    const sFrom = stateOfStore(a.payload.from_store);
    const sTo = stateOfStore(a.payload.to_store);
    checks.push({
      id: 'same_state',
      label: 'Même État',
      status: sFrom === sTo ? 'pass' : 'fail',
      detail:
        sFrom === sTo
          ? `${L(a.payload.from_store)} et ${L(a.payload.to_store)} sont tous deux en ${sTo}.`
          : `${sFrom} → ${sTo} : transfert entre États interdit.`,
    });
    checks.push({
      id: 'no_foods',
      label: 'Jamais d’alimentaire en transfert',
      status: cat === 'FOODS' ? 'fail' : 'pass',
      detail:
        cat === 'FOODS'
          ? 'FOODS doit passer par une commande fournisseur (chaîne du froid).'
          : `Catégorie ${cat} : transfert autorisé.`,
    });
  } else if (a.kind === 'order' && cat === 'FOODS') {
    checks.push({
      id: 'no_foods',
      label: 'Jamais d’alimentaire en transfert',
      status: 'pass',
      detail: 'Alimentaire : passe bien par une commande fournisseur.',
    });
  }

  const fid = (p.forecast_id ?? '').trim();
  const fakeId = !fid || /^(stub|none|null|-)$/i.test(fid);
  checks.push({
    id: 'forecast_id',
    label: 'Quantité citée depuis une prévision',
    status: fakeId ? (fid ? 'warn' : 'fail') : 'pass',
    detail: fakeId
      ? fid
        ? `forecast_id « ${fid} » : identifiant de démonstration, pas une vraie prévision.`
        : 'Aucun forecast_id : la quantité n’est rattachée à aucune prévision.'
      : `forecast_id ${fid}.`,
  });

  checks.push({
    id: 'reliability',
    label: 'Fiabilité suffisante',
    status: p.reliability === 'reliable' ? 'pass' : p.reliability === 'watch' ? 'warn' : 'fail',
    detail:
      p.reliability === 'reliable'
        ? 'Prévision fiable sur le backtest.'
        : p.reliability === 'watch'
          ? 'À surveiller : une seule des deux conditions tient. Vérifier avant d’engager plus.'
          : 'Pas fiable : l’agent doit le dire et rester prudent.',
  });

  if (kind === 'delist_item') {
    const essential = FIRST_NECESSITY_CATS.has(cat);
    checks.push({
      id: 'first_necessity',
      label: 'Première nécessité jamais retirée',
      status: essential ? 'fail' : 'pass',
      detail: essential
        ? `${itemLabel(p.item_id)} est de première nécessité (${cat}) : retrait interdit.`
        : `Catégorie ${cat} : retrait possible.`,
    });
  }

  if (a.kind === 'transfer') {
    const lookup = inp.items[a.payload.from_store];
    const surplus = surplusOf(lookup?.item);
    const qty = Math.max(p.qty_q90, decidedQty(a) ?? 0);
    checks.push({
      id: 'surplus',
      label: 'Quantité ≤ excédent du magasin source',
      status: surplus === null ? 'unknown' : qty <= surplus ? 'pass' : 'fail',
      detail:
        surplus === null
          ? lookup?.loading
            ? 'Chargement du stock source…'
            : `Stock de ${L(a.payload.from_store)} : ${NOT_SERVED}.`
          : `${q(qty)} demandées (q90${decidedQty(a) ? ' ou quantité validée' : ''}) pour un excédent de ${q(surplus)} à ${L(a.payload.from_store)}.`,
    });
    const days = daysToStockout(inp, a.payload.to_store);
    const destRow = inp.items[a.payload.to_store]?.item;
    const inNeed = days !== null || destRow?.kind === 'need';
    checks.push({
      id: 'dest_need',
      label: 'Le magasin destinataire est en besoin',
      status: inNeed ? 'pass' : inp.items[a.payload.to_store]?.loading ? 'unknown' : 'warn',
      detail: inNeed
        ? `${L(a.payload.to_store)} : ${days !== null ? `rupture prévue dans ${days} j` : 'signal de besoin'}.`
        : `Aucun signal de besoin trouvé pour ${L(a.payload.to_store)}.`,
    });
  }
  return checks;
}

// ---------------------------------------------------------------------------
// Alternatives
// ---------------------------------------------------------------------------

export function buildAlternatives(inp: StoryInputs, storesOfState: string[]): Alternative[] {
  const a = inp.action;
  const p = a.payload;
  const target = targetStore(a);
  const cat = itemCat(a);

  if (a.kind === 'transfer') {
    const chosen = surplusOf(inp.items[a.payload.from_store]?.item);
    return storesOfState
      .filter((s) => s !== a.payload.from_store && s !== target)
      .map<Alternative>((s) => {
        const lookup = inp.items[s];
        const surplus = surplusOf(lookup?.item);
        const days = daysToStockout(inp, s);
        let reason: string;
        if (lookup?.loading) reason = 'Chargement…';
        else if (days !== null)
          reason = `En besoin lui-même (rupture dans ${days} j) : rien à céder.`;
        else if (surplus === null)
          reason = lookup?.item
            ? `Stock ${NOT_SERVED}.`
            : lookup?.error
              ? `Données du rayon : ${NOT_SERVED}.`
              : `Aucun signal sur ${shortItemName(p.item_id)} dans ce magasin (ni besoin ni excédent).`;
        else if (surplus <= 0) reason = `Pas d’excédent (${q(surplus)}).`;
        else if (chosen !== null && surplus < chosen)
          reason = `Excédent plus faible : ${q(surplus)} contre ${q(chosen)} à ${storeName(a.payload.from_store)}.`;
        else if (chosen !== null)
          reason = `Excédent comparable ou plus élevé (${q(surplus)}) : l’agent n’explique pas ce choix.`;
        else
          reason = `Excédent de ${q(surplus)} ; celui de ${storeName(a.payload.from_store)} n’est pas connu.`;
        return { id: s, label: L(s), surplus, reason };
      });
  }

  if (a.kind === 'order') {
    const out: Alternative[] = [];
    const rejected = inp.run?.actions.find(
      (x) =>
        x.kind === 'transfer' &&
        x.payload.item_id === p.item_id &&
        x.payload.to_store === target &&
        x.status === 'rejected',
    );
    if (rejected && rejected.kind === 'transfer') {
      out.push({
        id: rejected.action_id,
        label: `Transfert ${L(rejected.payload.from_store)} → ${L(target)}`,
        surplus: null,
        reason: `Refusé par le responsable d’État (${rejected.action_id}) : le besoin reste ouvert.`,
      });
    }
    if (cat === 'FOODS') {
      out.push({
        id: 'transfer',
        label: 'Transfert dans l’État',
        surplus: null,
        reason: 'Impossible : alimentaire (chaîne du froid), uniquement par commande fournisseur.',
      });
      return out;
    }
    const donors = storesOfState
      .filter((s) => s !== target)
      .map((s) => ({ s, surplus: surplusOf(inp.items[s]?.item) }));
    const withSurplus = donors.filter((d) => d.surplus !== null && d.surplus > 0);
    if (withSurplus.length === 0) {
      const known = donors.some((d) => d.surplus !== null);
      out.push({
        id: 'transfer',
        label: 'Transfert dans l’État',
        surplus: null,
        reason: known
          ? 'Pas d’excédent dans l’État pour ce produit.'
          : `Excédents de l’État : ${NOT_SERVED}.`,
      });
    } else {
      for (const d of withSurplus)
        out.push({
          id: d.s,
          label: `Transfert depuis ${L(d.s)}`,
          surplus: d.surplus,
          reason: `Excédent de ${q(d.surplus ?? 0)} non utilisé : le superviseur n’explique pas ce choix.`,
        });
    }
    return out;
  }
  return [];
}

// ---------------------------------------------------------------------------
// Human decision
// ---------------------------------------------------------------------------

export function buildHumanDecision(a: Action): HumanDecision | null {
  if (a.status === 'pending') return null;
  return {
    status: ACTION_STATUS_LABELS[a.status],
    by: a.decided_by || undefined,
    qty: decidedQty(a) ?? undefined,
    at: a.decided_at || undefined,
  };
}
