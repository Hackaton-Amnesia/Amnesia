'use client';

// Leaflet map (client-only: loaded through next/dynamic with ssr: false by carte-view.tsx).
// Stores = circle markers, distribution centres = squares, agent decisions = Bézier arcs.

import { itemShortName } from '@/lib/item-names';
import L, { type Map as LeafletMap } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import Link from 'next/link';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import {
  CircleMarker,
  MapContainer,
  Marker,
  Pane,
  Polygon,
  Polyline,
  Popup,
  Tooltip,
  useMapEvents,
} from 'react-leaflet';

import { formatQty } from '@/components/shared/qty-range';
import { StoreName } from '@/components/shared/store-name';
import { nodeSentence } from '@/components/graph/flow-graph';
import {
  ACTION_STATUS_LABELS,
  RELIABILITY_LABELS,
  STATE_COLORS,
  STATE_LABELS,
  STATES,
  STORE_INFO,
  STORES,
} from '@/lib/constants';
import { DC_GEO, NATIONAL_BOUNDS, STATE_OUTLINES, STORE_GEO } from '@/lib/geo';
import type { FlowNode, StateId } from '@/lib/types';

import { AgentBadge } from '@/components/decision-inspector';
import './map.css';
import { dashFor, qtyWeight, ROUTE_COLORS, type MapRoute } from './routes';
import { UsBasemap } from './us-basemap';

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
  need: '#c4001d',
  surplus: '#3f6f9e',
  ok: '#8a8a94',
} as const;
const STATUS_TEXT = {
  need: 'Besoin',
  surplus: 'Surplus',
  ok: 'Équilibré',
} as const;

/** Circle radius (px) from stock risk: fewer days before stockout and more alerts = bigger. */
function storeRadius(n: FlowNode | undefined): number {
  if (!n) return 6;
  const d = n.kpis.days_to_stockout;
  const urgency = d === null ? 0 : Math.max(0, Math.min(1, (21 - d) / 21));
  return 6 + urgency * 5 + Math.min(n.kpis.n_alerts, 6) * 0.5;
}

export default function RouteMap(props: RouteMapProps) {
  const { offline, dark } = props;
  const [zoom, setZoom] = useState(4);
  /** Labels (route chips, store names) only from regional zoom; national view shows state summaries. */
  const detail = zoom >= DETAIL_ZOOM;
  // cacheComponents keeps a left page alive in a hidden <Activity>: its effects are torn down
  // (Leaflet map removed) but the tree stays. Coming back would revive the dead map and crash
  // ("Map container is being reused"). So the map only exists while the page is visible, and a
  // fresh one is built on every return.
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount/unmount toggle, see above
    setVisible(true);
    return () => setVisible(false);
  }, []);
  if (!visible) return <div className="h-full w-full" />;
  return (
    // MapContainer ignores className changes after mount: toggled classes live on the wrapper.
    <div
      className={`h-full w-full ${offline ? 'carte-offline' : ''} ${dark && !offline ? 'carte-dark' : ''}`}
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
        {offline ? <OfflineBackground /> : <UsBasemap dark={dark} />}

        {/* Panes mount their children once created: routes < stores. No pulse / flowing dots. */}
        <Pane name="carte-routes" style={{ zIndex: 410 }}>
          <Routes {...props} detail={detail} />
        </Pane>
        <Pane name="carte-stores" style={{ zIndex: 420 }}>
          <Stores {...props} detail={detail} />
        </Pane>
        {!detail && <StateSummaries routes={props.routes} onStateClick={props.onStateClick} />}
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
    className: 'carte-arrow',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: `<svg width="${size}" height="${size}" viewBox="0 0 20 20" style="transform:rotate(${angle}deg)"><path d="M3 3 L18 10 L3 17 L7 10 Z" fill="${color}" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>`,
  });
}

const LABEL_OFFSET: Record<MapRoute['arc']['labelSide'], [number, number]> = {
  left: [-4, 0],
  right: [4, 0],
  top: [0, -4],
  bottom: [0, 4],
};

const EMPTY_ICON = L.divIcon({ className: '', iconSize: [0, 0], html: '' });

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
  const rejected = e.status === 'rejected' || e.status === 'superseded';
  const w = qtyWeight(e.qty_median, maxQty) + (selected ? 1.5 : 0);
  const halo = qtyWeight(e.qty_q90, maxQty);
  const dash = dashFor(e);
  const flowClass = 'carte-appear';
  const baseOpacity = rejected ? 0.5 : 0.95;
  const opacity = dimmed ? baseOpacity * 0.3 : baseOpacity;
  const handlers = useMemo(() => ({ click: onClick }), [onClick]);
  const icon = useMemo(
    () => arrowIcon(color, route.arc.arrow.angle, selected ? 26 : 20),
    [color, route.arc.arrow.angle, selected],
  );

  return (
    <>
      {/* Single stroke: width ∝ median quantity, colour = status. */}
      <Polyline
        positions={route.arc.points}
        className={flowClass}
        interactive={false}
        pathOptions={{
          color,
          weight: w,
          opacity,
          dashArray: dash,
          lineCap: 'round',
        }}
      />
      {/* Wide invisible hit area: hover tooltip + click. */}
      <Polyline
        positions={route.arc.points}
        eventHandlers={handlers}
        pathOptions={{ color: '#000', weight: Math.max(halo, 24), opacity: 0 }}
      >
        <Tooltip pane="tooltipPane" sticky className="carte-hover" opacity={0.97}>
          <RouteHover route={route} />
        </Tooltip>
      </Polyline>
      <Marker
        position={route.arc.arrow.at}
        icon={icon}
        interactive={false}
        opacity={dimmed ? 0.3 : 1}
      />
      {/* Midpoint label (agent + quantities) only on the selected decision. */}
      {detail && selected && (
        <Marker position={route.arc.mid} icon={EMPTY_ICON} interactive={false} opacity={0}>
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
              className="flex cursor-pointer items-center gap-1.5 rounded-full border bg-white/95 py-0.5 pr-0.5 pl-2"
              style={{ borderColor: color }}
              title="Ouvrir la décision"
            >
              <span className="num text-sm font-bold" style={{ color }}>
                {formatQty(e.qty_median)}
                <span className="font-normal text-slate-500"> · {formatQty(e.qty_q90)}</span>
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
  const e = route.edge;
  const city = (id: string) => STORE_INFO[id as keyof typeof STORE_INFO]?.city ?? id;
  const from = route.fromId.startsWith('dc_') ? 'Fournisseur' : city(e.source);
  const unsure = e.reliability !== 'reliable';
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-sm font-semibold">
        {itemShortName(e.item_id)} : {from} → {city(e.target)}
      </span>
      <span className="text-xs text-muted-foreground">
        {formatQty(e.qty_median)} médiane, {formatQty(e.qty_q90)} q90,{' '}
        {ACTION_STATUS_LABELS[e.status].toLowerCase()}
        {unsure ? `, prévision ${RELIABILITY_LABELS[e.reliability]}` : ''}
      </span>
      <span className="text-xs text-[#b93a09]">Cliquer pour décider</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stores & distribution centres
// ---------------------------------------------------------------------------

function Stores({
  storeNodes,
  pendingStores,
  storeHref,
  detail,
}: RouteMapProps & { detail: boolean }) {
  return (
    <>
      {STORES.map((id, i) => {
        const g = STORE_GEO[id];
        // De-collide labels: a store close to an earlier one puts its label on the left.
        const crowded = STORES.slice(0, i).some((o) => {
          const og = STORE_GEO[o];
          return Math.abs(og.lat - g.lat) < 0.6 && Math.abs(og.lng - g.lng) < 1.2;
        });
        const node = storeNodes.get(id);
        const r = storeRadius(node);
        const status = node?.status ?? 'ok';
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
            labelLeft={crowded}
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
  labelLeft = false,
}: {
  detail: boolean;
  labelLeft?: boolean;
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
          radius={radius + 4}
          interactive={false}
          pathOptions={{
            color: ROUTE_COLORS.pending,
            weight: 1.5,
            fill: false,
            opacity: 0.9,
          }}
        />
      )}
      <CircleMarker
        center={pos}
        radius={radius}
        pathOptions={{
          color: '#fff',
          weight: 1.5,
          fillColor: fill,
          fillOpacity: 0.92,
        }}
      >
        <Tooltip
          pane="tooltipPane"
          key={detail ? 'label' : 'hover'}
          permanent={detail}
          direction={labelLeft ? 'left' : 'right'}
          offset={[labelLeft ? -(radius + 4) : radius + 4, 0]}
          className="carte-store-label"
        >
          {detail ? (
            <StoreName id={id} variant="short" className="font-semibold" />
          ) : node ? (
            <span className="font-semibold">{nodeSentence(node)}</span>
          ) : (
            <StoreName id={id} variant="short" className="font-semibold" />
          )}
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
  const status = node?.status ?? 'ok';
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
        <dd className="num text-right font-medium">{known ? formatQty(k.on_hand) : '—'}</dd>
        <dt className="text-slate-500">Demande méd. · q90</dt>
        <dd className="num text-right font-medium">
          {known ? `${formatQty(k.demand_median)} · ${formatQty(k.demand_q90)}` : '—'}
        </dd>
        <dt className="text-slate-500">Jours avant rupture</dt>
        <dd className="num text-right font-medium">
          {k?.days_to_stockout != null ? `${k.days_to_stockout} j` : '—'}
        </dd>
        <dt className="text-slate-500">Alertes</dt>
        <dd className="num text-right font-medium">{k ? k.n_alerts : '—'}</dd>
      </dl>
      {k && !known && (
        <p className="text-xs text-slate-500">Stock et demande pas encore servis par l’API.</p>
      )}
      {pending && (
        <p className="text-xs font-medium text-[#b93a09]">Décisions en attente sur ce magasin</p>
      )}
      <Link
        href={href}
        className="text-sm font-semibold text-[#b93a09] underline-offset-2 hover:underline"
      >
        Vue magasin →
      </Link>
    </div>
  );
}

function dcIcon(state: StateId) {
  return L.divIcon({
    className: '',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    html: `<div class="carte-dc" style="width:24px;height:24px;border-bottom-color:${STATE_COLORS[state].hex}">CD</div>`,
  });
}

function DistributionCentres({
  ordersByState,
}: {
  ordersByState: Partial<Record<StateId, number>>;
}) {
  const icons = useMemo(
    () => Object.fromEntries(STATES.map((s) => [s, dcIcon(s)])) as Record<StateId, L.DivIcon>,
    [],
  );
  return (
    <>
      {STATES.map((s) => {
        const dc = DC_GEO[s];
        const n = ordersByState[s] ?? 0;
        return (
          <Marker key={dc.id} position={[dc.lat, dc.lng]} icon={icons[s]} zIndexOffset={-100}>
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
                  <b className="num">{n}</b> commande{n > 1 ? 's' : ''} fournisseur sur la carte
                </span>
                <span className="text-xs text-slate-500">
                  Emplacement fictif : point de départ des commandes fournisseur de l’État.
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
        const pending = mine.filter((r) => r.edge.status === 'pending').length;
        return (
          <Marker key={s} position={STATE_SUMMARY_ANCHOR[s]} icon={EMPTY_ICON} interactive={false}>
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
                className="flex cursor-pointer flex-col items-start rounded-md border bg-white px-2.5 py-1.5 text-left shadow-xs hover:bg-muted"
                title={`Zoomer sur ${STATE_LABELS[s]}`}
              >
                <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                  <span
                    aria-hidden
                    className="size-2"
                    style={{ background: STATE_COLORS[s].hex }}
                  />
                  {STATE_LABELS[s]}
                </span>
                <span className="text-xs text-muted-foreground">
                  {mine.length} décision{mine.length > 1 ? 's' : ''}
                  {pending > 0 && <b className="text-[#b93a09]"> · {pending} en attente</b>}
                </span>
              </button>
            </Tooltip>
          </Marker>
        );
      })}
    </>
  );
}
