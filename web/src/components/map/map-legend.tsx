'use client';

import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { useState } from 'react';

import { cn } from '@/lib/utils';

import { ROUTE_COLORS } from './routes';

function Line({
  color,
  dash,
  opacity = 1,
  label,
}: {
  color: string;
  dash?: string;
  opacity?: number;
  label: string;
}) {
  return (
    <li className="flex items-center gap-2">
      <svg width="34" height="10" aria-hidden>
        <line
          x1="2"
          y1="5"
          x2="32"
          y2="5"
          stroke={color}
          strokeWidth="4"
          strokeDasharray={dash}
          strokeLinecap="round"
          opacity={opacity}
        />
      </svg>
      {label}
    </li>
  );
}

function Dot({ color, label, ring }: { color: string; label: string; ring?: boolean }) {
  return (
    <li className="flex items-center gap-2">
      <span className="flex w-[34px] justify-center">
        <span
          className="size-3.5 rounded-full border-2 border-white"
          style={{
            backgroundColor: ring ? 'transparent' : color,
            boxShadow: `0 0 0 ${ring ? 2.5 : 1}px ${color}`,
          }}
        />
      </span>
      {label}
    </li>
  );
}

/** Collapsible legend overlaid on the map. */
export function MapLegend({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={cn(
        'max-w-[230px] rounded-lg border bg-background/95 text-[11px] leading-tight shadow-sm',
        className,
      )}
    >
      <button
        type="button"
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 font-semibold"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        Légende{' '}
        {open ? <ChevronDownIcon className="size-3.5" /> : <ChevronUpIcon className="size-3.5" />}
      </button>
      {open && (
        <div className="flex flex-col gap-1.5 px-3 pb-2">
          <ul className="flex flex-col gap-1">
            <Line
              color={ROUTE_COLORS.pending}
              dash="10 4"
              label="En attente (flux animé vers la destination)"
            />
            <Line color={ROUTE_COLORS.approved} label="Approuvée / exécutée" />
            <Line color={ROUTE_COLORS.rejected} dash="1 6" opacity={0.6} label="Refusée" />
            <Line color="#475569" dash="5 5" label="Prévision à surveiller / pas fiable" />
          </ul>
          <p className="text-muted-foreground">
            Épaisseur = quantité médiane, halo = q90. Étiquette « médiane · q90 ».
          </p>
          <ul className="flex flex-col gap-1">
            <Dot color="#dc2626" label="Magasin en besoin (taille = risque)" />
            <Dot color="#2563eb" label="Magasin en surplus" />
            <Dot color="#64748b" label="Magasin équilibré" />
            <Dot color={ROUTE_COLORS.pending} ring label="Décision en attente" />
            <li className="flex items-center gap-2">
              <span className="flex w-[34px] justify-center">
                <span className="flex size-4 items-center justify-center rounded-sm bg-slate-900 text-[8px] font-bold text-white">
                  CD
                </span>
              </span>
              Centre de distribution (fictif)
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
