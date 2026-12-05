import type * as React from 'react';

import { STORE_INFO, storeLongLabel } from '@/lib/constants';
import type { StoreId } from '@/lib/types';
import { cn } from '@/lib/utils';

/**
 * A store as people say it: « Austin · Mueller » with the id as a small mono tag.
 * `variant="short"` → « Mueller · TX_3 » for tight spots (graph nodes, map labels).
 */
export function StoreName({
  id,
  variant = 'default',
  showId = true,
  className,
}: {
  id: string;
  variant?: 'default' | 'short';
  showId?: boolean;
  className?: string;
}) {
  const info = STORE_INFO[id as StoreId];
  if (!info) return <span className={cn('font-mono', className)}>{id}</span>;
  return (
    <span
      className={cn('inline-flex items-baseline gap-1.5', className)}
      title={storeLongLabel(id)}
    >
      <span>{variant === 'short' ? info.name : `${info.city} · ${info.name}`}</span>
      {showId && <span className="font-mono text-[0.8em] text-muted-foreground">{id}</span>}
    </span>
  );
}

const STORE_ID_RE = /\b(?:CA|TX|WI)_\d\b/g;

/** Replaces bare store ids in a string with « Austin · Mueller » (plain string). */
export function withStoreNames(text: string, format: 'city' | 'name' = 'name'): string {
  return text.replace(STORE_ID_RE, (id) => {
    const info = STORE_INFO[id as StoreId];
    if (!info) return id;
    return format === 'city' ? info.city : `${info.city} · ${info.name}`;
  });
}

/**
 * Renders a sentence coming from the API / lib (alerts, reasons) with every bare store id shown as
 * its human name (id kept in the tooltip). Text from lib can't be edited: format at render.
 */
export function StoreText({
  text,
  format = 'city',
  className,
}: {
  text: string;
  format?: 'city' | 'name';
  className?: string;
}) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(STORE_ID_RE)) {
    const id = m[0];
    const info = STORE_INFO[id as StoreId];
    if (!info || m.index === undefined) continue;
    parts.push(text.slice(last, m.index));
    parts.push(
      <span key={`${id}-${m.index}`} title={storeLongLabel(id)}>
        {format === 'city' ? info.city : `${info.city} · ${info.name}`}
      </span>,
    );
    last = m.index + id.length;
  }
  parts.push(text.slice(last));
  return <span className={className}>{parts}</span>;
}
