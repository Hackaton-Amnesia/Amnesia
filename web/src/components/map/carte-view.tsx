'use client';

// Map view (/carte): every agent decision as a route on a real map, clickable and replayable.

import type { Map as LeafletMap } from 'leaflet';
import {
  CloudOffIcon,
  MapPinnedIcon,
  MoonIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PauseIcon,
  PlayIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { RunStepper } from '@/components/overview/run-stepper';
import { useRunContext } from '@/components/providers/run-context';
import { AlertSummary } from '@/components/shared/alert-summary';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useFlowGraph } from '@/hooks/queries';
import { STATE_LABELS, STATES, STORES_BY_STATE } from '@/lib/constants';
import { boundsOf, NATIONAL_BOUNDS, STATE_BOUNDS, type Bounds } from '@/lib/geo';
import type { FlowNode, StateId } from '@/lib/types';

import {
  DecisionsPanel,
  DEFAULT_FILTERS,
  matchesFilters,
  type MapFilters,
} from './decisions-panel';
import { DecisionInspector, useDecisionStory } from '@/components/decision-inspector';
import { MapLegend } from './map-legend';
import { withStoreNames } from '@/components/shared/store-name';
import { withItemNames } from '@/lib/item-names';
import { buildRoutes, ROUTE_COLORS, type MapRoute } from './routes';

const RouteMap = dynamic(() => import('./route-map'), {
  ssr: false,
  loading: () => <Skeleton className="h-full w-full rounded-none" />,
});

const REPLAY_STEP_MS = 600;

export function CarteView() {
  const { runId, run, isLoading, error, hrefWithRun } = useRunContext();
  const graph = useFlowGraph(runId);

  const [map, setMap] = useState<LeafletMap | null>(null);
  const [filters, setFilters] = useState<MapFilters>(DEFAULT_FILTERS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [dark, setDark] = useState(false);
  const [offline, setOffline] = useState(false);
  /** Replay: number of routes revealed (null = everything shown). */
  const [revealed, setRevealed] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);

  const allRoutes = useMemo(
    () => buildRoutes(graph.data?.edges ?? [], run?.actions),
    [graph.data?.edges, run?.actions],
  );
  const filteredRoutes = useMemo(
    () => allRoutes.filter((r) => matchesFilters(r, filters)),
    [allRoutes, filters],
  );
  const total = filteredRoutes.length;
  const shownRoutes = useMemo(
    () => (revealed === null ? filteredRoutes : filteredRoutes.slice(0, revealed)),
    [filteredRoutes, revealed],
  );
  const latestRevealed = revealed !== null && revealed > 0 ? filteredRoutes[revealed - 1] : null;
  const maxQty = useMemo(() => Math.max(1, ...allRoutes.map((r) => r.edge.qty_q90)), [allRoutes]);

  const storeNodes = useMemo(() => {
    const m = new Map<string, FlowNode>();
    for (const n of graph.data?.nodes ?? []) if (n.type === 'store') m.set(n.id, n);
    return m;
  }, [graph.data?.nodes]);

  const pendingStores = useMemo(() => {
    const s = new Set<string>();
    for (const r of shownRoutes)
      if (r.edge.status === 'pending') {
        s.add(r.edge.target);
        if (r.edge.kind === 'transfer') s.add(r.edge.source);
      }
    return s;
  }, [shownRoutes]);

  const alertStores = useMemo(() => {
    const s = new Set<string>();
    for (const n of storeNodes.values())
      if (n.kpis.n_alerts > 0 && n.status === 'need') s.add(n.id);
    for (const a of run?.alerts ?? [])
      if (a.days_to_stockout !== null) a.store_ids.forEach((id) => s.add(id));
    return s;
  }, [storeNodes, run?.alerts]);

  const ordersByState = useMemo(() => {
    const o: Partial<Record<StateId, number>> = {};
    for (const r of shownRoutes) if (r.edge.kind === 'order') o[r.state] = (o[r.state] ?? 0) + 1;
    return o;
  }, [shownRoutes]);

  const counts = useMemo(() => {
    const c = { pending: 0, approved: 0, rejected: 0 };
    for (const a of run?.actions ?? []) {
      if (a.status === 'pending') c.pending++;
      else if (a.status === 'rejected') c.rejected++;
      else if (a.status !== 'superseded') c.approved++;
    }
    return c;
  }, [run?.actions]);

  // --- Camera -------------------------------------------------------------
  const flyTo = useCallback(
    (b: Bounds, maxZoom = 9) => map?.flyToBounds(b, { padding: [48, 48], duration: 0.9, maxZoom }),
    [map],
  );
  const flyToRoute = useCallback(
    (r: MapRoute) => flyTo(boundsOf([r.from, r.to, r.arc.mid], 0.5), 8.5),
    [flyTo],
  );

  // Deep link `?vue=TX` (demo video): fly to that state once the map is ready.
  const searchParams = useSearchParams();
  const vue = searchParams.get('vue')?.toUpperCase();
  useEffect(() => {
    if (map && vue && vue in STORES_BY_STATE) {
      map.fitBounds(STATE_BOUNDS[vue as StateId], { padding: [48, 48] });
    }
  }, [map, vue]);

  const openDecision = useCallback(
    (actionId: string, fly: boolean) => {
      setSelectedId(actionId);
      setInspectId(actionId);
      const r = allRoutes.find((x) => x.action_id === actionId);
      if (fly && r) flyToRoute(r);
    },
    [allRoutes, flyToRoute],
  );
  const onRouteClick = useCallback((id: string) => openDecision(id, false), [openDecision]);

  // --- Replay ---------------------------------------------------------------
  useEffect(() => {
    if (!playing) return;
    const t = window.setInterval(() => {
      setRevealed((n) => {
        const next = (n ?? 0) + 1;
        if (next >= total) {
          setPlaying(false);
          return total;
        }
        return next;
      });
    }, REPLAY_STEP_MS);
    return () => window.clearInterval(t);
  }, [playing, total]);

  const startReplay = () => {
    setSelectedId(null);
    setInspectId(null);
    setRevealed(0);
    setPlaying(true);
    flyTo(NATIONAL_BOUNDS, 5);
  };

  const onTilesFailed = useCallback(() => setOffline(true), []);
  const storeHref = useCallback((id: string) => hrefWithRun(`/magasins/${id}`), [hrefWithRun]);

  // --- States ---------------------------------------------------------------
  if (error && !run) return <ErrorState title="Impossible de charger l’exécution" error={error} />;
  if (isLoading && !run) return <LoadingState label="Chargement de l’exécution…" />;
  if (!runId || !run)
    return (
      <EmptyState
        icon={MapPinnedIcon}
        title="Aucune exécution"
        description="Lancez une exécution depuis la vue Logistique pour voir les décisions des agents sur la carte."
        action={
          <Button asChild variant="outline" size="sm">
            <Link href={hrefWithRun('/logistique')}>Aller à la vue Logistique</Link>
          </Button>
        }
      />
    );

  const stockoutAlerts = run.alerts.filter((a) => a.days_to_stockout !== null);

  return (
    <div className="flex min-h-[620px] flex-col gap-3 md:h-[calc(100svh-var(--header-height)-3.5rem)]">
      {/* Header strip: run status + counts + replay. */}
      <div className="flex flex-col gap-2 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="text-xl font-semibold">Carte des décisions</h1>
          <span className="flex items-center gap-3 text-sm">
            <Count color={ROUTE_COLORS.pending} n={counts.pending} label="en attente" />
            <Count color={ROUTE_COLORS.approved} n={counts.approved} label="approuvées" />
            <Count color={ROUTE_COLORS.rejected} n={counts.rejected} label="refusées" />
          </span>
          <ReplayControls
            total={total}
            revealed={revealed}
            playing={playing}
            onStart={startReplay}
            onToggle={() => setPlaying((p) => !p)}
            onScrub={(n) => {
              setPlaying(false);
              setRevealed(n >= total ? null : n);
            }}
            onReset={() => {
              setPlaying(false);
              setRevealed(null);
            }}
          />
        </div>
        <RunStepper status={run.status} className="hidden lg:flex" />
        {latestRevealed && (
          <ReplayCaption route={latestRevealed} index={revealed ?? 0} total={total} />
        )}
      </div>

      {stockoutAlerts.length > 0 && (
        <AlertSummary
          alerts={stockoutAlerts}
          actionLabel="Voir sur la carte"
          onSelect={(a) => flyTo(STATE_BOUNDS[a.state_id])}
        />
      )}

      <p className="text-sm text-muted-foreground">
        Chaque flèche est une décision proposée par un agent : un transfert de stock entre deux
        magasins du même État, ou une commande au fournisseur depuis le centre de distribution (CD).
        Épaisseur = quantité médiane, couleur = statut (en attente, approuvée, refusée). Survolez
        pour lire la décision en mots, cliquez pour voir pourquoi et décider.
      </p>

      <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
        {/* Map */}
        <div className="flex min-h-[480px] min-w-0 flex-1 flex-col gap-2">
          {/* Camera + background controls: outside the map so they never cover it. */}
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex flex-wrap gap-1 rounded-lg border bg-background/95 p-1 shadow-sm">
              <Button size="sm" variant="ghost" onClick={() => flyTo(NATIONAL_BOUNDS, 5)}>
                National
              </Button>
              {STATES.map((s) => (
                <Button key={s} size="sm" variant="ghost" onClick={() => flyTo(STATE_BOUNDS[s])}>
                  {STATE_LABELS[s]}
                </Button>
              ))}
            </div>
            <div className="flex gap-1 rounded-lg border bg-background/95 p-1 shadow-sm">
              <Button
                size="sm"
                variant={dark ? 'secondary' : 'ghost'}
                onClick={() => setDark((d) => !d)}
                aria-pressed={dark}
                disabled={offline}
              >
                <MoonIcon /> Fond sombre
              </Button>
              <Button
                size="sm"
                variant={offline ? 'secondary' : 'ghost'}
                onClick={() => setOffline((o) => !o)}
                aria-pressed={offline}
                title="Basculer sur le fond hors ligne (plan B sans réseau)"
              >
                <CloudOffIcon /> Hors ligne
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                className="hidden md:inline-flex"
                onClick={() => setPanelOpen((o) => !o)}
                aria-label={
                  panelOpen
                    ? 'Masquer le panneau des décisions'
                    : 'Afficher le panneau des décisions'
                }
              >
                {panelOpen ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
              </Button>
            </div>
          </div>

          <div className="relative isolate min-h-0 flex-1 overflow-hidden rounded-lg border">
            <RouteMap
              storeNodes={storeNodes}
              routes={shownRoutes}
              maxQty={maxQty}
              selectedActionId={selectedId}
              pendingStores={pendingStores}
              alertStores={alertStores}
              ordersByState={ordersByState}
              dark={dark}
              offline={offline}
              onTilesFailed={onTilesFailed}
              onRouteClick={onRouteClick}
              onStateClick={(s) => flyTo(STATE_BOUNDS[s])}
              onMapReady={setMap}
              storeHref={storeHref}
            />

            {offline && (
              <div className="absolute top-16 left-1/2 z-[1000] -translate-x-1/2 rounded-full border border-watch/50 bg-background/95 px-3 py-1 text-sm font-medium text-watch shadow">
                <CloudOffIcon className="mr-1 inline size-4" />
                Fond de carte hors ligne : contours simplifiés des États
              </div>
            )}

            {graph.isError && (
              <div className="absolute inset-x-4 top-16 z-[1000]">
                <ErrorState
                  title="Décisions indisponibles"
                  error={graph.error}
                  onRetry={() => graph.refetch()}
                />
              </div>
            )}
            {graph.isSuccess && allRoutes.length === 0 && (
              <div className="absolute top-1/2 left-1/2 z-[1000] -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-background/95 px-4 py-3 text-center shadow">
                <p className="font-medium">Aucune décision d’agent pour l’instant</p>
                <p className="text-sm text-muted-foreground">
                  Les routes apparaîtront dès que les agents d’État et le superviseur auront
                  proposé.
                </p>
              </div>
            )}

            <MapLegend className="absolute top-2 right-2 z-[1000]" />
            <span className="absolute bottom-2 left-2 z-[1000] rounded bg-background/90 px-2 py-0.5 text-xs text-muted-foreground shadow-sm">
              Emplacements fictifs
            </span>
          </div>
        </div>

        {/* Decisions panel */}
        {panelOpen && (
          <aside className="flex max-h-[70svh] min-h-0 w-full flex-col overflow-hidden rounded-lg border bg-card md:max-h-none md:w-[380px] md:shrink-0">
            <div className="flex items-center justify-between border-b px-3 py-2">
              <h2 className="font-semibold">Décisions des agents</h2>
              <span className="text-xs text-muted-foreground">
                {shownRoutes.length} / {allRoutes.length}
              </span>
            </div>
            {graph.isLoading ? (
              <LoadingState className="p-3" label="Chargement des décisions…" rows={4} />
            ) : (
              <DecisionsPanel
                routes={shownRoutes}
                allRoutes={allRoutes}
                filters={filters}
                onFiltersChange={(f) => {
                  setFilters(f);
                  setRevealed(null);
                  setPlaying(false);
                }}
                selectedActionId={selectedId}
                onSelect={(id) => openDecision(id, true)}
              />
            )}
          </aside>
        )}
      </div>

      <DecisionInspector
        actionId={inspectId}
        variant="sheet"
        onClose={() => {
          setInspectId(null);
          setSelectedId(null);
        }}
      />
    </div>
  );
}

function Count({ color, n, label }: { color: string; n: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="size-2.5 rounded-full" style={{ backgroundColor: color }} />
      <b className="num">{n}</b> {label}
    </span>
  );
}

function ReplayControls({
  total,
  revealed,
  playing,
  onStart,
  onToggle,
  onScrub,
  onReset,
}: {
  total: number;
  revealed: number | null;
  playing: boolean;
  onStart: () => void;
  onToggle: () => void;
  onScrub: (n: number) => void;
  onReset: () => void;
}) {
  const value = revealed ?? total;
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2">
      {revealed === null ? (
        <Button size="sm" onClick={onStart} disabled={total === 0}>
          <PlayIcon /> Rejouer l’exécution
        </Button>
      ) : (
        <>
          <Button size="sm" variant="outline" onClick={revealed >= total ? onStart : onToggle}>
            {playing ? <PauseIcon /> : <PlayIcon />}
            {playing ? 'Pause' : revealed >= total ? 'Rejouer' : 'Reprendre'}
          </Button>
          <Button size="sm" variant="ghost" onClick={onReset}>
            Tout afficher
          </Button>
        </>
      )}
      <input
        type="range"
        min={0}
        max={total}
        step={1}
        value={value}
        onChange={(e) => onScrub(Number(e.target.value))}
        disabled={total === 0}
        className="w-36 accent-primary"
        aria-label="Chronologie des décisions"
      />
      <span className="num w-14 text-sm text-muted-foreground">
        {value} / {total}
      </span>
    </div>
  );
}

function ReplayCaption({ route, index, total }: { route: MapRoute; index: number; total: number }) {
  const story = useDecisionStory(route.action_id);
  return (
    <p className="flex items-center gap-2 text-sm">
      <span
        className="num rounded-full px-2 py-0.5 text-xs font-semibold text-white"
        style={{ backgroundColor: ROUTE_COLORS[route.edge.status] }}
      >
        {index} / {total}
      </span>
      <span className="truncate">
        {story?.headline ?? withItemNames(withStoreNames(route.edge.reason))}
      </span>
    </p>
  );
}
