// Fictitious geography for the map view (/carte). M5 stores are anonymous: each store is
// placed on a real city of its state, and each state gets one fictitious distribution centre
// near a logistics hub. Pure data + math, no Leaflet import (safe on the server).

import type { StateId, StoreId } from "./types";

export type LatLng = [number, number]; // [lat, lng]
export type Bounds = [LatLng, LatLng]; // [south-west, north-east]

export interface StoreGeo {
  city: string;
  lat: number;
  lng: number;
}

/** Store → city (approximate city-centre coordinates). */
export const STORE_GEO: Record<StoreId, StoreGeo> = {
  CA_1: { city: "Fresno", lat: 36.7378, lng: -119.7871 },
  CA_2: { city: "Sacramento", lat: 38.5816, lng: -121.4944 },
  CA_3: { city: "San Jose", lat: 37.3382, lng: -121.8863 },
  CA_4: { city: "Bakersfield", lat: 35.3733, lng: -119.0187 },
  TX_1: { city: "Waco", lat: 31.5493, lng: -97.1467 },
  TX_2: { city: "San Antonio", lat: 29.4241, lng: -98.4936 },
  TX_3: { city: "Austin", lat: 30.2672, lng: -97.7431 },
  WI_1: { city: "Madison", lat: 43.0731, lng: -89.4012 },
  WI_2: { city: "Green Bay", lat: 44.5133, lng: -88.0133 },
  WI_3: { city: "Eau Claire", lat: 44.8113, lng: -91.4985 },
};

export interface DistributionCentre {
  id: string;
  state_id: StateId;
  name: string;
  hub: string;
  lat: number;
  lng: number;
}

/** One fictitious supplier distribution centre per state (source of supplier orders). */
export const DC_GEO: Record<StateId, DistributionCentre> = {
  CA: {
    id: "dc_CA",
    state_id: "CA",
    name: "Centre de distribution Ouest (fictif)",
    hub: "Stockton",
    lat: 37.9577,
    lng: -121.2908,
  },
  TX: {
    id: "dc_TX",
    state_id: "TX",
    name: "Centre de distribution Sud (fictif)",
    hub: "Dallas–Fort Worth",
    lat: 32.8998,
    lng: -97.0403,
  },
  WI: {
    id: "dc_WI",
    state_id: "WI",
    name: "Centre de distribution Nord (fictif)",
    hub: "Oshkosh",
    lat: 44.0247,
    lng: -88.5426,
  },
};

/** Fly-to bounds per state (padded around the stores and DC, not the full state). */
export const STATE_BOUNDS: Record<StateId, Bounds> = {
  CA: [
    [34.6, -123.2],
    [39.4, -118.2],
  ],
  TX: [
    [28.7, -100.2],
    [33.6, -95.6],
  ],
  WI: [
    [42.5, -92.6],
    [45.6, -87.2],
  ],
};

/** Contiguous US view that holds the three states. */
export const NATIONAL_BOUNDS: Bounds = [
  [27.5, -125],
  [47.5, -86],
];

/**
 * Very simplified state outlines ([lat, lng] rings) for the offline fallback background
 * (plan B when OSM tiles cannot load). Good enough to recognise the shapes on a projector.
 */
export const STATE_OUTLINES: Record<StateId, LatLng[]> = {
  CA: [
    [42.0, -124.2],
    [42.0, -120.0],
    [39.0, -120.0],
    [35.0, -114.6],
    [34.3, -114.1],
    [32.7, -114.7],
    [32.5, -117.1],
    [33.7, -118.3],
    [34.0, -118.8],
    [34.4, -119.6],
    [34.5, -120.6],
    [35.6, -121.3],
    [36.6, -121.9],
    [37.5, -122.5],
    [38.0, -123.0],
    [39.0, -123.7],
    [40.4, -124.4],
    [41.5, -124.1],
  ],
  TX: [
    [36.5, -103.0],
    [36.5, -100.0],
    [34.56, -100.0],
    [33.8, -98.0],
    [33.9, -96.5],
    [33.6, -94.04],
    [31.0, -93.6],
    [29.7, -93.8],
    [29.3, -94.7],
    [28.0, -97.0],
    [26.0, -97.2],
    [26.4, -98.7],
    [27.5, -99.5],
    [29.8, -101.4],
    [29.0, -103.2],
    [29.7, -104.5],
    [31.0, -105.6],
    [32.0, -106.6],
    [32.0, -103.0],
  ],
  WI: [
    [46.6, -92.3],
    [46.7, -90.4],
    [46.0, -89.0],
    [45.8, -88.1],
    [45.4, -87.6],
    [45.3, -86.9],
    [44.0, -87.6],
    [43.0, -87.9],
    [42.5, -87.8],
    [42.5, -90.6],
    [43.0, -91.2],
    [43.8, -91.3],
    [44.6, -92.3],
    [45.3, -92.8],
    [46.0, -92.3],
  ],
};

export function storeLatLng(storeId: string): LatLng | null {
  const g = STORE_GEO[storeId as StoreId];
  return g ? [g.lat, g.lng] : null;
}

export function storeCity(storeId: string): string | null {
  return STORE_GEO[storeId as StoreId]?.city ?? null;
}

export function dcLatLng(state: StateId): LatLng {
  const d = DC_GEO[state];
  return [d.lat, d.lng];
}

// ---------------------------------------------------------------------------
// Arcs: quadratic Bézier between two points, computed in Web-Mercator space so the
// curve looks the same at every zoom level (Mercator is conformal: angles are zoom-invariant).
// ---------------------------------------------------------------------------

const R = 6378137;

function project([lat, lng]: LatLng): [number, number] {
  const x = (R * lng * Math.PI) / 180;
  const clamped = Math.max(Math.min(lat, 85), -85);
  const y = R * Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
  return [x, y];
}

function unproject([x, y]: [number, number]): LatLng {
  const lng = (x / R) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI);
  return [lat, lng];
}

export interface Arc {
  /** Sampled points along the curve, from source to target. */
  points: LatLng[];
  /** Point at t = 0.5 (label anchor). */
  mid: LatLng;
  /** Point and heading (degrees, screen space, 0 = east, clockwise) where the arrowhead sits. */
  arrow: { at: LatLng; angle: number };
  /** Convex side of the curve (screen): where the midpoint label goes, clear of the chord. */
  labelSide: "left" | "right" | "top" | "bottom";
}

/**
 * Quadratic Bézier from `a` to `b`. `bend` is the control-point offset as a fraction of the
 * chord length (perpendicular, to the left of the direction of travel); arcs sharing the same
 * pair of endpoints get different bends so they fan out instead of overlapping.
 */
export function bezierArc(
  a: LatLng,
  b: LatLng,
  bend = 0.22,
  samples = 40,
  arrowT = 0.62,
): Arc {
  const p0 = project(a);
  const p2 = project(b);
  const dx = p2[0] - p0[0];
  const dy = p2[1] - p0[1];
  // Perpendicular (left of travel in projected space, y pointing north).
  const c: [number, number] = [
    (p0[0] + p2[0]) / 2 - dy * bend,
    (p0[1] + p2[1]) / 2 + dx * bend,
  ];
  const at = (t: number): [number, number] => {
    const u = 1 - t;
    return [
      u * u * p0[0] + 2 * u * t * c[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * c[1] + t * t * p2[1],
    ];
  };
  const points: LatLng[] = [];
  for (let i = 0; i <= samples; i++) points.push(unproject(at(i / samples)));
  // Tangent at arrowT: derivative of the quadratic Bézier.
  const t = arrowT;
  const tx = 2 * (1 - t) * (c[0] - p0[0]) + 2 * t * (p2[0] - c[0]);
  const ty = 2 * (1 - t) * (c[1] - p0[1]) + 2 * t * (p2[1] - c[1]);
  // Screen y points down: negate the projected y to get a CSS rotation.
  const angle = (Math.atan2(-ty, tx) * 180) / Math.PI;
  // Normal pointing to the control point, in screen axes (x east, y down).
  const nx = -dy * Math.sign(bend || 1);
  const ny = -dx * Math.sign(bend || 1);
  const labelSide: Arc["labelSide"] =
    Math.abs(nx) >= Math.abs(ny) * 0.6
      ? nx > 0
        ? "right"
        : "left"
      : ny > 0
        ? "bottom"
        : "top";
  return {
    points,
    mid: unproject(at(0.5)),
    arrow: { at: unproject(at(t)), angle },
    labelSide,
  };
}

/** Bend for the i-th of n arcs between the same endpoints: 0.22, 0.36, 0.08, 0.5, … */
export function fanBend(index: number): number {
  const step = 0.14;
  if (index === 0) return 0.22;
  const k = Math.ceil(index / 2);
  return index % 2 === 1 ? 0.22 + k * step : 0.22 - k * step;
}

/** Point at fraction t along a sampled polyline (by index, samples are near-uniform). */
export function pointAlong(points: LatLng[], t: number): LatLng {
  const f = Math.min(Math.max(t, 0), 1) * (points.length - 1);
  const i = Math.floor(f);
  const j = Math.min(i + 1, points.length - 1);
  const r = f - i;
  return [
    points[i][0] + (points[j][0] - points[i][0]) * r,
    points[i][1] + (points[j][1] - points[i][1]) * r,
  ];
}

/** Bounds of a set of points, padded by `pad` degrees. */
export function boundsOf(points: LatLng[], pad = 0.6): Bounds {
  const lats = points.map((p) => p[0]);
  const lngs = points.map((p) => p[1]);
  return [
    [Math.min(...lats) - pad, Math.min(...lngs) - pad],
    [Math.max(...lats) + pad, Math.max(...lngs) + pad],
  ];
}
