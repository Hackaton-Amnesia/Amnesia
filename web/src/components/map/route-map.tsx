"use client";

// Leaflet map (client-only: loaded through next/dynamic with ssr: false by carte-view.tsx).
// Stores = circle markers, distribution centres = squares, agent decisions = Bézier arcs.

import L, { type Map as LeafletMap } from "leaflet";
import "leaflet/dist/leaflet.css";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CircleMarker,
  MapContainer,
  Marker,
  Pane,
  Polygon,
  Polyline,
  Popup,
  TileLayer,
  Tooltip,
  useMap,
  useMapEvents,
} from "react-leaflet";

import { formatQty } from "@/components/shared/qty-range";
import { StoreName } from "@/components/shared/store-name";
import {
  ACTION_STATUS_LABELS,
  RELIABILITY_LABELS,
  STATE_COLORS,
  STATE_LABELS,
  STATES,
  STORES,
  storeLabel,
} from "@/lib/constants";
import {
  DC_GEO,
  NATIONAL_BOUNDS,
  pointAlong,
  STATE_OUTLINES,
  STORE_GEO,
} from "@/lib/geo";
import type { FlowNode, StateId } from "@/lib/types";

import { AgentBadge, useDecisionStory } from "@/components/decision-inspector";
import "./map.css";
import { dashFor, qtyWeight, ROUTE_COLORS, type MapRoute } from "./routes";

export interface RouteMapProps {
  storeNodes: Map<string, FlowNode>;
  routes: MapRoute[];
  maxQty: number;
  selectedActionId: string | null;
  pendingStores: Set<string>;
  alertStores: Set<string>;
  ordersByState: Partial<Record<StateId, number>>;
  dark: boolean;
  offline: boolean;
  onTilesFailed: () => void;
  onRouteClick: (actionId: string) => void;
  onStateClick: (state: StateId) => void;
  onMapReady: (map: LeafletMap) => void;
  storeHref: (storeId: string) => string;
}

const STATUS_FILL = {
  need: "#dc2626",
  surplus: "#2563eb",
  ok: "#64748b",
} as const;
const STATUS_TEXT = {
  need: "Besoin",
  surplus: "Surplus",
  ok: "Équilibré",
} as const;

/** Circle radius (px) from stock risk: fewer days before stockout and more alerts = bigger. */
function storeRadius(n: FlowNode | undefined): number {
  if (!n) return 10;
  const d = n.kpis.days_to_stockout;
  const urgency = d === null ? 0 : Math.max(0, Math.min(1, (21 - d) / 21));
  return 9 + urgency * 9 + Math.min(n.kpis.n_alerts, 6) * 0.8;
}

export default function RouteMap(props: RouteMapProps) {
  const { offline, dark } = props;
  const tileHandlers = useTileWatchdog(props.onTilesFailed);
  const [zoom, setZoom] = useState(4);
  /** Labels (route chips, store names) only from regional zoom; national view shows state summaries. */
  const detail = zoom >= DETAIL_ZOOM;
  return (
    // MapContainer ignores className changes after mount: toggled classes live on the wrapper.
    <div
      className={`h-full w-full ${offline ? "carte-offline" : ""} ${dark && !offline ? "carte-dark" : ""}`}
    >
      <MapContainer
        bounds={NATIONAL_BOUNDS}
        boundsOptions={{ padding: [16, 16] }}
        zoomSnap={0.25}
        zoomDelta={0.5}
        wheelPxPerZoomLevel={90}
        className="carte-map h-full w-full"
        attributionControl
      >
        <MapReady onMapReady={props.onMapReady} onZoom={setZoom} />
        {offline ? (
          <OfflineBackground />
        ) : (
          <TileLayer
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            maxZoom={18}
            eventHandlers={tileHandlers}
          />
        )}

        {/* Panes mount their children once created: halos < routes < stores. */}
        <Pane name="carte-pulse" style={{ zIndex: 390 }}>
          <AlertPulses
            storeNodes={props.storeNodes}
            alertStores={props.alertStores}
          />
        </Pane>
        <Pane name="carte-routes" style={{ zIndex: 410 }}>
          <Routes {...props} detail={detail} />
          <FlowDots routes={props.routes} />
        </Pane>
        <Pane name="carte-stores" style={{ zIndex: 420 }}>
          <Stores {...props} detail={detail} />
        </Pane>
        {!detail && (
          <StateSummaries
            routes={props.routes}
            onStateClick={props.onStateClick}
          />
        )}
        <DistributionCentres ordersByState={props.ordersByState} />
      </MapContainer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Map plumbing
// ---------------------------------------------------------------------------

const DETAIL_ZOOM = 5.75;

function MapReady({
  onMapReady,
  onZoom,
}: {
  onMapReady: (map: LeafletMap) => void;
  onZoom: (z: number) => void;
}) {
  const map = useMapEvents({ zoomend: () => onZoom(map.getZoom()) });
  useEffect(() => {
    onMapReady(map);
    onZoom(map.getZoom());
    // Panel collapse / window resize: Leaflet must re-measure its container.
    const ro = new ResizeObserver(() => map.invalidateSize({ pan: false }));
    ro.observe(map.getContainer());
    return () => ro.disconnect();
  }, [map, onMapReady, onZoom]);
  return null;
}

/**
 * Plan B detector: switch to the offline background when the browser is offline, when several
 * tiles fail before any loads, or when no tile has loaded after 8 s.
 */
function useTileWatchdog(onFailed: () => void) {
  const state = useRef({ loaded: 0, errors: 0, fired: false });
  const cb = useRef(onFailed);
  useEffect(() => {
    cb.current = onFailed;
  }, [onFailed]);

  useEffect(() => {
    const s = state.current;
    const fire = () => {
      if (s.fired) return;
      s.fired = true;
      cb.current();
    };
    if (typeof navigator !== "undefined" && navigator.onLine === false) fire();
    const t = window.setTimeout(() => {
      if (s.loaded === 0) fire();
    }, 8000);
    return () => window.clearTimeout(t);
  }, []);

  return useMemo(
    () => ({
      tileload: () => {
        state.current.loaded += 1;
      },
      tileerror: () => {
        const s = state.current;
        s.errors += 1;
        if (s.loaded === 0 && s.errors >= 4 && !s.fired) {
          s.fired = true;
          cb.current();
        }
      },
    }),
    [],
  );
}

function OfflineBackground() {
  return (
    <>
      {STATES.map((s) => (
        <Polygon
          key={s}
          positions={STATE_OUTLINES[s]}
          interactive={false}
          pathOptions={{
            color: STATE_COLORS[s].hex,
            weight: 2,
            fillColor: STATE_COLORS[s].hex,
            fillOpacity: 0.08,
          }}
        >
          <Tooltip
            pane="tooltipPane"
            permanent
            direction="center"
            className="carte-store-label"
            opacity={0.75}
          >
            {STATE_LABELS[s]}
          </Tooltip>
        </Polygon>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// Decision routes
// ---------------------------------------------------------------------------

function arrowIcon(color: string, angle: number, size: number) {
  return L.divIcon({
    className: "carte-arrow",
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: `<svg width="${size}" height="${size}" viewBox="0 0 20 20" style="transform:rotate(${angle}deg)"><path d="M3 3 L18 10 L3 17 L7 10 Z" fill="${color}" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>`,
  });
}

const LABEL_OFFSET: Record<MapRoute["arc"]["labelSide"], [number, number]> = {
  left: [-4, 0],
  right: [4, 0],
  top: [0, -4],
  bottom: [0, 4],
};

const EMPTY_ICON = L.divIcon({ className: "", iconSize: [0, 0], html: "" });

function Routes({
  routes,
  maxQty,
  selectedActionId,
  onRouteClick,
  detail,
}: RouteMapProps & { detail: boolean }) {
  return (
    <>
      {routes.map((r) => (
        <RouteArc
          key={`${r.action_id}:${r.edge.status}:${r.edge.reliability}`}
          route={r}
          detail={detail || selectedActionId === r.action_id}
          maxQty={maxQty}
          selected={selectedActionId === r.action_id}
          dimmed={!!selectedActionId && selectedActionId !== r.action_id}
          onClick={() => onRouteClick(r.action_id)}
        />
      ))}
    </>
  );
}

function RouteArc({
  route,
  maxQty,
  selected,
  dimmed,
  onClick,
  detail,
}: {
  route: MapRoute;
  detail: boolean;
  maxQty: number;
  selected: boolean;
  dimmed: boolean;
  onClick: () => void;
}) {
  const e = route.edge;
  const color = ROUTE_COLORS[e.status];
  const rejected = e.status === "rejected" || e.status === "superseded";
  const w = qtyWeight(e.qty_median, maxQty) + (selected ? 2.5 : 0);
  const halo = qtyWeight(e.qty_q90, maxQty) + 6 + (selected ? 4 : 0);
  const dash = dashFor(e);
  const flowClass =
    e.status === "pending"
      ? dash === "7 9"
        ? "carte-flow-16"
        : "carte-flow-24"
      : "carte-appear";
  const baseOpacity = rejected ? 0.5 : 0.95;
  const opacity = dimmed ? baseOpacity * 0.3 : baseOpacity;
  const handlers = useMemo(() => ({ click: onClick }), [onClick]);
  const icon = useMemo(
    () => arrowIcon(color, route.arc.arrow.angle, selected ? 26 : 20),
    [color, route.arc.arrow.angle, selected],
  );

  return (
    <>
      {/* Uncertainty halo: width ∝ q90. */}
      <Polyline
        positions={route.arc.points}
        interactive={false}
        pathOptions={{
          color,
          weight: halo,
          opacity: dimmed ? 0.05 : rejected ? 0.08 : selected ? 0.32 : 0.18,
          lineCap: "round",
        }}
      />
      {/* Main stroke: width ∝ median, dashes flow while pending. */}
      <Polyline
        positions={route.arc.points}
        className={flowClass}
        interactive={false}
        pathOptions={{
          color,
          weight: w,
          opacity,
          dashArray: dash,
          lineCap: "round",
        }}
      />
      {/* Wide invisible hit area: hover tooltip + click. */}
      <Polyline
        positions={route.arc.points}
        eventHandlers={handlers}
        pathOptions={{ color: "#000", weight: Math.max(halo, 18), opacity: 0 }}
      >
        <Tooltip
          pane="tooltipPane"
          sticky
          className="carte-hover"
          opacity={0.97}
        >
          <RouteHover route={route} />
        </Tooltip>
      </Polyline>
      <Marker
        position={route.arc.arrow.at}
        icon={icon}
        interactive={false}
        opacity={dimmed ? 0.3 : 1}
      />
      {/* Midpoint label: « médiane · q90 » + proposing agent. */}
      {detail && (
        <Marker
          position={route.arc.mid}
          icon={EMPTY_ICON}
          interactive={false}
          opacity={0}
        >
          <Tooltip
            pane="tooltipPane"
            permanent
            interactive
            direction={route.arc.labelSide}
            offset={LABEL_OFFSET[route.arc.labelSide]}
            className="carte-route-label"
            opacity={dimmed ? 0.35 : 1}
          >
            <button
              type="button"
              onClick={onClick}
              className="flex cursor-pointer items-center gap-1.5 rounded-full border bg-white/95 py-0.5 pr-0.5 pl-2 shadow-md transition-transform hover:scale-105"
              style={{
                borderColor: color,
                boxShadow: selected ? `0 0 0 3px ${color}55` : undefined,
                textDecoration: rejected ? "line-through" : undefined,
              }}
              title="Ouvrir la décision"
            >
              <span className="num text-sm font-bold" style={{ color }}>
                {formatQty(e.qty_median)}
                <span className="font-normal text-slate-500">
                  {" "}
                  · {formatQty(e.qty_q90)}
                </span>
              </span>
              <AgentBadge agent={e.proposed_by} size="sm" />
            </button>
          </Tooltip>
        </Marker>
      )}
    </>
  );
}

function RouteHover({ route }: { route: MapRoute }) {
  const story = useDecisionStory(route.action_id);
  const e = route.edge;
  const from = route.fromId.startsWith("dc_")
    ? DC_GEO[route.state].name
    : storeLabel(e.source);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium tracking-wide text-slate-500 uppercase">
        {e.kind === "transfer" ? "Transfert" : "Commande fournisseur"} ·{" "}
        {ACTION_STATUS_LABELS[e.status]}
      </span>
      <span className="font-semibold">{story?.headline ?? e.reason}</span>
      <span className="text-xs text-slate-600">
        {from} → {storeLabel(e.target)} · {e.item_id}
      </span>
      <span className="text-xs text-slate-600">
        {formatQty(e.qty_median)} à la médiane · {formatQty(e.qty_q90)} au q90 ·
        prévision {RELIABILITY_LABELS[e.reliability]}
      </span>
      <span className="text-xs text-violet-700">
        Cliquer pour ouvrir la décision
      </span>
    </div>
  );
}

/** One dot per pending route, gliding from source to target (imperative rAF loop, cheap). */
function FlowDots({ routes }: { routes: MapRoute[] }) {
  const map = useMap();
  const pending = useMemo(
    () => routes.filter((r) => r.edge.status === "pending"),
    [routes],
  );
  useEffect(() => {
    if (pending.length === 0) return;
    const reduce = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const dots = pending.map((r) =>
      L.circleMarker(r.arc.points[0], {
        pane: "carte-routes",
        radius: 4.5,
        color: "#fff",
        weight: 2,
        fillColor: ROUTE_COLORS.pending,
        fillOpacity: 1,
        interactive: false,
      }).addTo(map),
    );
    if (reduce) {
      dots.forEach((d, i) =>
        d.setLatLng(pointAlong(pending[i].arc.points, 0.85)),
      );
      return () => dots.forEach((d) => d.remove());
    }
    let raf = 0;
    const period = 2600;
    const tick = (now: number) => {
      dots.forEach((d, i) => {
        const t = ((now + i * 370) % period) / period;
        d.setLatLng(pointAlong(pending[i].arc.points, t));
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      dots.forEach((d) => d.remove());
    };
  }, [map, pending]);
  return null;
}

// ---------------------------------------------------------------------------
// Stores & distribution centres
// ---------------------------------------------------------------------------

function pulseIcon(radius: number) {
  const size = Math.round((radius + 16) * 2);
  return L.divIcon({
    className: "carte-pulse",
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: "<span></span><span></span>",
  });
}

function AlertPulses({
  storeNodes,
  alertStores,
}: Pick<RouteMapProps, "storeNodes" | "alertStores">) {
  return (
    <>
      {STORES.filter((id) => alertStores.has(id)).map((id) => (
        <Marker
          key={id}
          position={[STORE_GEO[id].lat, STORE_GEO[id].lng]}
          icon={pulseIcon(storeRadius(storeNodes.get(id)))}
          interactive={false}
          keyboard={false}
        />
      ))}
    </>
  );
}

function Stores({
  storeNodes,
  pendingStores,
  storeHref,
  detail,
}: RouteMapProps & { detail: boolean }) {
  return (
    <>
      {STORES.map((id) => {
        const g = STORE_GEO[id];
        const node = storeNodes.get(id);
        const r = storeRadius(node);
        const status = node?.status ?? "ok";
        const pos: [number, number] = [g.lat, g.lng];
        return (
          <StoreMarker
            key={id}
            id={id}
            pos={pos}
            radius={r}
            fill={STATUS_FILL[status]}
            node={node}
            pending={pendingStores.has(id)}
            href={storeHref(id)}
            detail={detail}
          />
        );
      })}
    </>
  );
}

function StoreMarker({
  id,
  pos,
  radius,
  fill,
  node,
  pending,
  href,
  detail,
}: {
  detail: boolean;
  id: string;
  pos: [number, number];
  radius: number;
  fill: string;
  node: FlowNode | undefined;
  pending: boolean;
  href: string;
}) {
  return (
    <>
      {pending && (
        <CircleMarker
          center={pos}
          radius={radius + 6}
          interactive={false}
          pathOptions={{
            color: ROUTE_COLORS.pending,
            weight: 3,
            fill: false,
            opacity: 0.9,
          }}
        />
      )}
      <CircleMarker
        center={pos}
        radius={radius}
        pathOptions={{
          color: "#fff",
          weight: 2.5,
          fillColor: fill,
          fillOpacity: 0.92,
        }}
      >
        <Tooltip
          pane="tooltipPane"
          key={detail ? "label" : "hover"}
          permanent={detail}
          direction="right"
          offset={[radius + 4, 0]}
          className="carte-store-label"
        >
          <StoreName id={id} variant="short" className="font-semibold" />
        </Tooltip>
        <Popup pane="popupPane" minWidth={240}>
          <StorePopup id={id} node={node} pending={pending} href={href} />
        </Popup>
      </CircleMarker>
    </>
  );
}

function StorePopup({
  id,
  node,
  pending,
  href,
}: {
  id: string;
  node: FlowNode | undefined;
  pending: boolean;
  href: string;
}) {
  const k = node?.kpis;
  const known = k && k.stock_known !== false;
  const status = node?.status ?? "ok";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <StoreName id={id} className="text-base font-semibold" />
        <span
          className="rounded-full px-2 py-0.5 text-xs font-semibold text-white"
          style={{ backgroundColor: STATUS_FILL[status] }}
        >
          {STATUS_TEXT[status]}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-500">Stock</dt>
        <dd className="num text-right font-medium">
          {known ? formatQty(k.on_hand) : "—"}
        </dd>
        <dt className="text-slate-500">Demande méd. · q90</dt>
        <dd className="num text-right font-medium">
          {known
            ? `${formatQty(k.demand_median)} · ${formatQty(k.demand_q90)}`
            : "—"}
        </dd>
        <dt className="text-slate-500">Jours avant rupture</dt>
        <dd className="num text-right font-medium">
          {k?.days_to_stockout != null ? `${k.days_to_stockout} j` : "—"}
        </dd>
        <dt className="text-slate-500">Alertes</dt>
        <dd className="num text-right font-medium">{k ? k.n_alerts : "—"}</dd>
      </dl>
      {k && !known && (
        <p className="text-xs text-slate-500">
          Stock et demande pas encore servis par l’API.
        </p>
      )}
      {pending && (
        <p className="text-xs font-medium text-violet-700">
          Décisions en attente sur ce magasin
        </p>
      )}
      <Link
        href={href}
        className="text-sm font-semibold text-violet-700 underline-offset-2 hover:underline"
      >
        Vue magasin →
      </Link>
    </div>
  );
}

function dcIcon(state: StateId) {
  return L.divIcon({
    className: "",
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    html: `<div class="carte-dc" style="width:30px;height:30px;background:${STATE_COLORS[state].hex}">CD</div>`,
  });
}

function DistributionCentres({
  ordersByState,
}: {
  ordersByState: Partial<Record<StateId, number>>;
}) {
  const icons = useMemo(
    () =>
      Object.fromEntries(STATES.map((s) => [s, dcIcon(s)])) as Record<
        StateId,
        L.DivIcon
      >,
    [],
  );
  return (
    <>
      {STATES.map((s) => {
        const dc = DC_GEO[s];
        const n = ordersByState[s] ?? 0;
        return (
          <Marker
            key={dc.id}
            position={[dc.lat, dc.lng]}
            icon={icons[s]}
            zIndexOffset={-100}
          >
            <Tooltip
              pane="tooltipPane"
              direction="left"
              offset={[-16, 0]}
              className="carte-store-label"
            >
              {dc.name}
            </Tooltip>
            <Popup pane="popupPane" minWidth={220}>
              <div className="flex flex-col gap-1">
                <span className="text-base font-semibold">{dc.name}</span>
                <span className="text-sm text-slate-600">
                  Près de {dc.hub} · {STATE_LABELS[s]}
                </span>
                <span className="text-sm">
                  <b className="num">{n}</b> commande{n > 1 ? "s" : ""}{" "}
                  fournisseur sur la carte
                </span>
                <span className="text-xs text-slate-500">
                  Emplacement fictif : point de départ des commandes fournisseur
                  de l’État.
                </span>
              </div>
            </Popup>
          </Marker>
        );
      })}
    </>
  );
}

/** Where the per-state summary chip sits at national zoom (clear of the stores). */
const STATE_SUMMARY_ANCHOR: Record<StateId, [number, number]> = {
  CA: [41.2, -119.2],
  TX: [34.6, -100.2],
  WI: [47.4, -89.8],
};

/** National zoom: one clickable chip per state « Texas · 3 décisions · 2 en attente ». */
function StateSummaries({
  routes,
  onStateClick,
}: {
  routes: MapRoute[];
  onStateClick: (s: StateId) => void;
}) {
  return (
    <>
      {STATES.map((s) => {
        const mine = routes.filter((r) => r.state === s);
        const pending = mine.filter((r) => r.edge.status === "pending").length;
        return (
          <Marker
            key={s}
            position={STATE_SUMMARY_ANCHOR[s]}
            icon={EMPTY_ICON}
            interactive={false}
          >
            <Tooltip
              pane="tooltipPane"
              permanent
              interactive
              direction="center"
              className="carte-route-label"
            >
              <button
                type="button"
                onClick={() => onStateClick(s)}
                className="flex cursor-pointer flex-col items-start rounded-lg border-2 bg-white/95 px-3 py-1.5 text-left shadow-md transition-transform hover:scale-105"
                style={{ borderColor: STATE_COLORS[s].hex }}
                title={`Zoomer sur ${STATE_LABELS[s]}`}
              >
                <span
                  className="text-sm font-bold"
                  style={{ color: STATE_COLORS[s].hex }}
                >
                  {STATE_LABELS[s]}
                </span>
                <span className="text-xs text-slate-700">
                  {mine.length} décision{mine.length > 1 ? "s" : ""}
                  {pending > 0 && (
                    <b className="text-violet-700"> · {pending} en attente</b>
                  )}
                </span>
              </button>
            </Tooltip>
          </Marker>
        );
      })}
    </>
  );
}
