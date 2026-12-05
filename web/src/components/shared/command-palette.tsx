'use client';

// ⌘K / Ctrl+K command palette: jump to any page, any store (by city, name or id) or any pending
// decision (opens it in the decision inspector on the map).

import {
  BotIcon,
  FactoryIcon,
  MapIcon,
  NetworkIcon,
  SearchIcon,
  StoreIcon,
  TruckIcon,
  WorkflowIcon,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import { useRunContext } from '@/components/providers/run-context';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command';
import { STATE_LABELS, STATES, STORE_INFO, STORES_BY_STATE } from '@/lib/constants';
import { cn } from '@/lib/utils';

export const PAGES = [
  {
    href: '/logistique',
    label: 'Logistique nationale',
    icon: NetworkIcon,
    keywords: ['accueil', 'flux', 'alertes'],
  },
  {
    href: '/carte',
    label: 'Carte des décisions',
    icon: MapIcon,
    keywords: ['map', 'routes', 'rejouer'],
  },
  {
    href: '/graphe',
    label: 'Graphe des décisions',
    icon: WorkflowIcon,
    keywords: ['réseau', 'graph'],
  },
  {
    href: '/agents',
    label: 'Console des agents',
    icon: BotIcon,
    keywords: ['langfuse', 'trace', 'agents'],
  },
] as const;

/** Appends a query param to an href that may already carry `?run=`. */
function withParam(href: string, key: string, value: string): string {
  return `${href}${href.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(value)}`;
}

export function CommandPalette({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const { run, hrefWithRun } = useRunContext();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pending = useMemo(
    () => (run?.actions ?? []).filter((a) => a.status === 'pending'),
    [run?.actions],
  );

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  const cityOf = (id: string) => STORE_INFO[id as keyof typeof STORE_INFO]?.city ?? id;

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className={cn('h-8 gap-2 px-2.5 text-muted-foreground', className)}
        onClick={() => setOpen(true)}
        aria-label="Rechercher un magasin, une page ou une décision"
      >
        <SearchIcon />
        <span className="hidden lg:inline">Rechercher…</span>
        <kbd className="pointer-events-none hidden rounded border bg-muted px-1.5 font-mono text-[10px] font-medium sm:inline">
          ⌘K
        </kbd>
      </Button>
      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title="Recherche rapide"
        description="Aller à une page, un magasin ou une décision en attente"
        className="sm:max-w-xl"
      >
        <Command>
          <CommandInput placeholder="Ville, magasin (TX_3), page, décision…" />
          <CommandList className="max-h-[60vh]">
            <CommandEmpty>Aucun résultat.</CommandEmpty>
            {pending.length > 0 && (
              <CommandGroup heading={`Décisions en attente (${pending.length})`}>
                {pending.map((a) => {
                  const p = a.payload;
                  const from = a.kind === 'transfer' ? cityOf(a.payload.from_store) : 'Fournisseur';
                  const to = cityOf(
                    a.kind === 'transfer' ? a.payload.to_store : a.payload.store_id,
                  );
                  const Icon = a.kind === 'order' ? FactoryIcon : TruckIcon;
                  return (
                    <CommandItem
                      key={a.action_id}
                      value={`${a.action_id} ${from} ${to} ${p.item_id} ${a.kind === 'order' ? 'commande' : 'transfert'}`}
                      onSelect={() => go(withParam(hrefWithRun('/carte'), 'decision', a.action_id))}
                    >
                      <Icon className="text-primary" />
                      <span>
                        {a.kind === 'order' ? 'Commande' : 'Transfert'} {from} → {to}
                      </span>
                      <span className="num truncate text-xs text-muted-foreground">
                        {p.item_id}
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
            <CommandGroup heading="Pages">
              {PAGES.map((p) => (
                <CommandItem
                  key={p.href}
                  value={`${p.label} ${p.keywords.join(' ')}`}
                  onSelect={() => go(hrefWithRun(p.href))}
                >
                  <p.icon />
                  {p.label}
                </CommandItem>
              ))}
            </CommandGroup>
            {STATES.map((state) => (
              <CommandGroup key={state} heading={`Magasins · ${STATE_LABELS[state]}`}>
                {STORES_BY_STATE[state].map((id) => {
                  const info = STORE_INFO[id];
                  return (
                    <CommandItem
                      key={id}
                      value={`${info.city} ${info.name} ${id} ${STATE_LABELS[state]}`}
                      onSelect={() => go(hrefWithRun(`/magasins/${id}`))}
                    >
                      <StoreIcon />
                      <span>
                        {info.city} · {info.name}
                      </span>
                      <CommandShortcut className="font-mono tracking-normal">{id}</CommandShortcut>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
