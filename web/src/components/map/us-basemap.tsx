'use client';

// Fond de carte dessiné par nous : les contours des États américains (jeu public us-atlas, 115 Ko,
// embarqué), sans aucune tuile ni service en ligne. La carte marche donc hors ligne, n'affiche que ce
// qui sert la décision, et prend les couleurs de l'interface.
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { useMemo } from 'react';
import { GeoJSON, Pane } from 'react-leaflet';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import statesTopology from 'us-atlas/states-10m.json';

/** Les trois États où l'enseigne a des magasins (codes FIPS de us-atlas). */
const ACTIVE = new Set(['06', '48', '55']); // Californie, Texas, Wisconsin
/** Hors de la vue continentale : on ne les dessine pas. */
const SKIP = new Set(['02', '15', '60', '66', '69', '72', '78']); // Alaska, Hawaï, territoires

type StateProps = { name: string };

function useStates(): FeatureCollection<Geometry, StateProps> {
  return useMemo(() => {
    const topology = statesTopology as unknown as Topology<{ states: GeometryCollection<StateProps> }>;
    const all = feature(topology, topology.objects.states) as FeatureCollection<Geometry, StateProps>;
    return { ...all, features: all.features.filter((f) => !SKIP.has(String(f.id))) };
  }, []);
}

export function UsBasemap({ dark }: { dark: boolean }) {
  const states = useStates();
  const style = (f?: Feature<Geometry, StateProps>) => {
    const active = f ? ACTIVE.has(String(f.id)) : false;
    if (dark) {
      return {
        color: active ? '#6d6d78' : '#34343a',
        weight: active ? 1.25 : 0.75,
        fillColor: active ? '#27272b' : '#1a1a1e',
        fillOpacity: 1,
      };
    }
    return {
      color: active ? '#8a8a94' : '#d6d6d1',
      weight: active ? 1.25 : 0.75,
      fillColor: active ? '#ffffff' : '#f1f1ec',
      fillOpacity: 1,
    };
  };
  return (
    // Sous les halos, les trajets et les magasins.
    <Pane name="carte-fond" style={{ zIndex: 200 }}>
      <GeoJSON key={dark ? 'dark' : 'light'} data={states} style={style} interactive={false} />
    </Pane>
  );
}
