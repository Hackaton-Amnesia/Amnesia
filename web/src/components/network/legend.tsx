// Legend of both layouts: sizes, colors, dash meaning. Large text for a projector.

import type { ReactNode } from 'react';

import { STATE_COLORS } from '@/lib/constants';
import { cn } from '@/lib/utils';

import {
  NODE_STATUS_HEX,
  REAL_HEX,
  REPLACED_HEX,
  STATUS_HEX,
  STUB_HEX,
  type GraphMode,
} from './model';

function Line({
  color,
  dash,
  width = 4,
  flowing,
  faded,
}: {
  color: string;
  dash?: string;
  width?: number;
  flowing?: boolean;
  faded?: boolean;
}) {
  return (
    <svg width="46" height="14" className="shrink-0" aria-hidden>
      <line
        x1="2"
        y1="7"
        x2="34"
        y2="7"
        stroke={color}
        strokeWidth={width}
        strokeDasharray={dash}
        opacity={faded ? 0.5 : 1}
        strokeLinecap={dash?.startsWith('1 ') ? 'round' : 'butt'}
      />
      {flowing && (
        <line
          x1="2"
          y1="7"
          x2="34"
          y2="7"
          stroke="#fff"
          strokeWidth={1.8}
          strokeDasharray="4 13"
          className="network-flow"
        />
      )}
      <path d="M34,1 L45,7 L34,13 z" fill={color} opacity={faded ? 0.5 : 1} />
    </svg>
  );
}

function Dot({
  fill,
  ring,
  size = 18,
  dashed,
}: {
  fill: string;
  ring: string;
  size?: number;
  dashed?: boolean;
}) {
  return (
    <span
      className="inline-block shrink-0 rounded-full"
      style={{
        width: size,
        height: size,
        backgroundColor: fill,
        border: `3px ${dashed ? 'dashed' : 'solid'} ${ring}`,
      }}
    />
  );
}

function Item({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      {icon}
      <span>{children}</span>
    </span>
  );
}

export function GraphLegend({ mode, className }: { mode: GraphMode; className?: string }) {
  return (
    <details className={cn('group rounded-lg border bg-card p-3 text-sm', className)}>
      <summary className="cursor-pointer font-medium text-muted-foreground select-none">
        Légende
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <span className="font-semibold">Décisions</span>
          <Item icon={<Line color={STATUS_HEX.pending} />}>En attente de l’humain</Item>
          <Item icon={<Line color={STATUS_HEX.approved} />}>Approuvée / exécutée</Item>
          <Item icon={<Line color={STATUS_HEX.rejected} dash="1 6" faded />}>Refusée</Item>
          <Item icon={<Line color="#475569" dash="8 5" />}>
            Prévision à surveiller ou pas fiable
          </Item>
          {mode === 'network' ? (
            <>
              <Item
                icon={
                  <svg width="46" height="18" aria-hidden>
                    <line
                      x1="2"
                      y1="9"
                      x2="44"
                      y2="9"
                      stroke="#475569"
                      strokeOpacity={0.18}
                      strokeWidth={16}
                      strokeLinecap="round"
                    />
                    <line x1="2" y1="9" x2="44" y2="9" stroke="#475569" strokeWidth={5} />
                  </svg>
                }
              >
                Épaisseur = quantité médiane
              </Item>
              <span>
                <span className="num rounded border-2 bg-background px-1.5 font-bold">
                  310 · 420
                </span>{' '}
                = médiane · q90
              </span>
            </>
          ) : (
            <>
              <Item icon={<Line color={REPLACED_HEX} dash="10 6" />}>
                Transfert refusé, repris en commande
              </Item>
              <Item icon={<Line color="#94a3b8" dash="3 5" width={2} />}>
                Signal → décision qu’il a déclenchée
              </Item>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <span className="font-semibold">Nœuds</span>
          {mode === 'network' ? (
            <>
              <Item icon={<Dot fill="#fff" ring={NODE_STATUS_HEX.need} />}>
                Besoin (rupture prévue)
              </Item>
              <Item icon={<Dot fill="#fff" ring={NODE_STATUS_HEX.surplus} />}>Excédent</Item>
              <Item icon={<Dot fill="#fff" ring={NODE_STATUS_HEX.ok} />}>Équilibré</Item>
              <Item
                icon={
                  <span className="inline-flex items-end gap-1">
                    <Dot fill="#fff" ring="#94a3b8" size={12} />
                    <Dot fill="#fff" ring="#94a3b8" size={22} />
                  </span>
                }
              >
                Taille = risque · chiffre = jours avant rupture (ou nb d’alertes)
              </Item>
              {(['CA', 'TX', 'WI'] as const).map((s) => (
                <Item
                  key={s}
                  icon={<Dot fill={STATE_COLORS[s].hex} ring={`${STATE_COLORS[s].hex}55`} />}
                >
                  {s}
                </Item>
              ))}
              <Item icon={<Dot fill="#0f172a" ring="#334155" />}>Fournisseurs</Item>
            </>
          ) : (
            <>
              <Item icon={<Dot fill="#334155" ring="#94a3b8" />}>Chaîne de prévision (code)</Item>
              <Item icon={<Dot fill="#fee2e2" ring="#dc2626" />}>Signal</Item>
              <Item icon={<Dot fill={STATE_COLORS.TX.hex} ring={`${STATE_COLORS.TX.hex}55`} />}>
                Agent d’État
              </Item>
              <Item icon={<Dot fill="#334155" ring="#33415533" />}>Superviseur</Item>
              <Item icon={<Dot fill={STATUS_HEX.pending} ring="#7c3aed44" size={14} />}>
                Décision (taille = q90)
              </Item>
              <Item icon={<Dot fill="#0f172a" ring="#cbd5e1" />}>Humain</Item>
              <Item
                icon={
                  <span
                    className="rounded-full px-2 py-0.5 text-xs font-bold text-white"
                    style={{ backgroundColor: REAL_HEX }}
                  >
                    réel
                  </span>
                }
              >
                sortie réelle du moteur
              </Item>
              <Item
                icon={
                  <span
                    className="rounded-full px-2 py-0.5 text-xs font-bold text-white"
                    style={{ backgroundColor: STUB_HEX }}
                  >
                    démonstration
                  </span>
                }
              >
                contenu de démonstration, pas une sortie réelle
              </Item>
            </>
          )}
          {mode === 'chain' && (
            <Item icon={<Dot fill="#fff" ring="#475569" dashed />}>
              Bord pointillé = fiabilité limitée
            </Item>
          )}
        </div>
      </div>
    </details>
  );
}
