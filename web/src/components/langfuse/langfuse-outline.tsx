'use client';

// Vue ordonnée de la trace : une ligne par étape, dans l'ordre du temps, repliée par défaut.
// Les étapes répétées (même nom) sont regroupées en une ligne « nom × N ».
// Même données que l'arbre complet ; on ne montre le détail que si on le demande.

import { useMemo, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

import { LangfuseObservationDetail } from './langfuse-trace-tree';
import { isErrorObservation, type LfObservation } from './model';
import { typeMeta } from './shared';

const GROUP_FROM = 4; // à partir de 4 appels identiques, on regroupe

interface Totals {
  ms: number;
  tokens: number;
  cost: number;
  gens: number;
  tools: number;
  errors: number;
}

interface Item {
  key: string;
  obs: LfObservation;
  children: Item[];
  /** Défini pour une ligne de regroupement : le nombre d'appels qu'elle résume. */
  count?: number;
  totals: Totals;
}

const int = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

function fmtUsd(v: number): string {
  if (!v) return '—';
  return `${v < 0.01 ? v.toFixed(4) : v.toFixed(2)} $`.replace('.', ',');
}

function ownMs(o: LfObservation): number {
  if (o.latencyMs != null) return o.latencyMs;
  if (!o.endTime) return 0;
  return Math.max(0, new Date(o.endTime).getTime() - new Date(o.startTime).getTime());
}

function sum(items: Item[]): Totals {
  const t: Totals = { ms: 0, tokens: 0, cost: 0, gens: 0, tools: 0, errors: 0 };
  for (const i of items) {
    t.ms += i.totals.ms;
    t.tokens += i.totals.tokens;
    t.cost += i.totals.cost;
    t.gens += i.totals.gens;
    t.tools += i.totals.tools;
    t.errors += i.totals.errors;
  }
  return t;
}

function build(observations: LfObservation[]): Item[] {
  const ids = new Set(observations.map((o) => o.id));
  const byParent = new Map<string, LfObservation[]>();
  for (const o of observations) {
    const parent =
      o.parentObservationId && ids.has(o.parentObservationId) && o.parentObservationId !== o.id
        ? o.parentObservationId
        : '';
    byParent.set(parent, [...(byParent.get(parent) ?? []), o]);
  }
  const make = (o: LfObservation): Item => {
    const kids = (byParent.get(o.id) ?? [])
      .sort((a, b) => a.startTime.localeCompare(b.startTime))
      .map(make);
    const below = sum(kids);
    const type = String(o.type).toUpperCase();
    return {
      key: o.id,
      obs: o,
      children: regroup(kids, o.id),
      totals: {
        ms: ownMs(o),
        tokens: below.tokens + (o.totalTokens || 0),
        cost: below.cost + (o.totalCost ?? 0),
        gens: below.gens + (type === 'GENERATION' ? 1 : 0),
        tools: below.tools + (type === 'TOOL' ? 1 : 0),
        errors: below.errors + (isErrorObservation(o) ? 1 : 0),
      },
    };
  };
  const roots = (byParent.get('') ?? [])
    .sort((a, b) => a.startTime.localeCompare(b.startTime))
    .map(make);
  return regroup(roots, 'root');
}

/** Les étapes sœurs qui portent le même nom deviennent une seule ligne « nom × N ». */
function regroup(items: Item[], parentKey: string): Item[] {
  const sameName = new Map<string, Item[]>();
  for (const i of items) {
    const k = `${i.obs.type}:${i.obs.name}`;
    sameName.set(k, [...(sameName.get(k) ?? []), i]);
  }
  const out: Item[] = [];
  const done = new Set<string>();
  for (const i of items) {
    const k = `${i.obs.type}:${i.obs.name}`;
    const group = sameName.get(k);
    if (!group || group.length < GROUP_FROM) {
      out.push(i);
    } else if (!done.has(k)) {
      done.add(k);
      out.push({
        key: `group:${parentKey}:${k}`,
        obs: i.obs,
        children: group,
        count: group.length,
        totals: sum(group),
      });
    }
  }
  return out;
}

export function LangfuseOutline({
  observations,
  className,
}: {
  observations: LfObservation[];
  className?: string;
}) {
  const roots = useMemo(() => build(observations), [observations]);
  // Une seule racine : on l'ouvre pour montrer les étapes. Tout le reste est replié.
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(roots.length === 1 ? [roots[0].key] : []),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = observations.find((o) => o.id === selectedId) ?? null;
  const scale = Math.max(1, ...roots.map((r) => r.totals.ms));

  const rows: { item: Item; depth: number }[] = [];
  const walk = (items: Item[], depth: number) => {
    for (const item of items) {
      rows.push({ item, depth });
      if (open.has(item.key)) walk(item.children, depth + 1);
    }
  };
  walk(roots, 0);

  const toggle = (item: Item) => {
    if (!item.count) setSelectedId(item.obs.id);
    if (!item.children.length) return;
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(item.key)) next.delete(item.key);
      else next.add(item.key);
      return next;
    });
  };

  return (
    <div className={cn('flex flex-col gap-3 pt-2 lg:flex-row', className)}>
      <div className="min-w-0 flex-1 rounded-lg border">
        <div className="grid grid-cols-[minmax(0,1fr)_7rem_4.5rem] gap-3 border-b px-3 py-2 text-xs text-muted-foreground @2xl/main:grid-cols-[minmax(0,1fr)_9rem_5rem_4.5rem]">
          <span>Étape</span>
          <span>Durée</span>
          <span className="hidden text-right @2xl/main:block">Tokens</span>
          <span className="text-right">Coût</span>
        </div>
        <ul className="flex flex-col">
          {rows.map(({ item, depth }) => {
            const meta = typeMeta(item.obs);
            const Icon = meta.icon;
            const expandable = item.children.length > 0;
            const isOpen = open.has(item.key);
            const t = item.totals;
            const inside = [
              t.gens > (item.count ? 0 : String(item.obs.type).toUpperCase() === 'GENERATION' ? 1 : 0)
                ? `${t.gens} appel(s) modèle`
                : null,
              t.tools > 0 ? `${t.tools} outil(s)` : null,
            ].filter(Boolean);
            return (
              <li key={item.key} className="border-b last:border-b-0">
                <button
                  type="button"
                  onClick={() => toggle(item)}
                  aria-expanded={expandable ? isOpen : undefined}
                  className={cn(
                    'grid w-full grid-cols-[minmax(0,1fr)_7rem_4.5rem] items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted/60 @2xl/main:grid-cols-[minmax(0,1fr)_9rem_5rem_4.5rem]',
                    selectedId === item.obs.id && !item.count && 'bg-muted',
                  )}
                >
                  <span
                    className="flex min-w-0 items-center gap-2"
                    style={{ paddingLeft: depth * 18 }}
                  >
                    {expandable ? (
                      isOpen ? (
                        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                      )
                    ) : (
                      <span className="size-4 shrink-0" />
                    )}
                    <Icon className={cn('size-4 shrink-0', meta.className)} />
                    <span className={cn('truncate', depth === 0 && 'font-medium')}>
                      {item.obs.name || meta.label}
                      {item.count ? <span className="num text-muted-foreground"> × {item.count}</span> : null}
                    </span>
                    {inside.length > 0 && (
                      <span className="hidden shrink-0 text-xs text-muted-foreground @xl/main:inline">
                        {inside.join(' · ')}
                      </span>
                    )}
                    {t.errors > 0 && (
                      <span className="shrink-0 rounded bg-destructive/10 px-1.5 text-xs font-medium text-destructive">
                        {t.errors} erreur(s)
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="hidden h-1.5 flex-1 overflow-hidden rounded-full bg-muted @2xl/main:block">
                      <span
                        className="block h-full rounded-full bg-primary/70"
                        style={{ width: `${Math.max(2, Math.min(100, (t.ms / scale) * 100))}%` }}
                      />
                    </span>
                    <span className="num shrink-0 text-xs">{fmtMs(t.ms)}</span>
                  </span>
                  <span className="num hidden text-right text-xs text-muted-foreground @2xl/main:block">
                    {t.tokens ? int.format(t.tokens) : '—'}
                  </span>
                  <span className="num text-right text-xs">{fmtUsd(t.cost)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <aside className="lg:w-80 lg:shrink-0">
        {selected ? (
          <LangfuseObservationDetail observation={selected} onClose={() => setSelectedId(null)} />
        ) : (
          <p className="py-2 text-sm text-muted-foreground">
            Cliquez une étape pour l’ouvrir et voir son détail.
          </p>
        )}
      </aside>
    </div>
  );
}
