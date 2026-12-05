'use client';

// Adapted from the shadcn `dashboard-01` block (site-header).
// Carries: page title, run status, role switcher (+ store picker), mock / synthetic-stock badges.

import { usePathname, useRouter } from 'next/navigation';

import { useRunContext } from '@/components/providers/run-context';
import { StatusBadge } from '@/components/shared/badges';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { IS_MOCK } from '@/lib/api';

const STAGE_LABELS: Record<string, string> = {
  forecast: 'Prévision',
  agents: 'Agents',
};
import { STATE_LABELS, STATES, STORES_BY_STATE } from '@/lib/constants';

type Role = 'logisticien' | 'directeur';
const DEFAULT_STORE = 'TX_3';
const ON = 'data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';

function titleFor(pathname: string): string {
  if (pathname.startsWith('/magasins/')) {
    const [, , store, , dept] = pathname.split('/');
    return dept ? `Magasin ${store} · rayon ${dept}` : `Magasin ${store}`;
  }
  if (pathname.startsWith('/agents')) return 'Console des agents';
  return 'Logistique nationale';
}

export function SiteHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const { run, hrefWithRun } = useRunContext();

  const role: Role = pathname.startsWith('/magasins') ? 'directeur' : 'logisticien';
  const currentStore = pathname.startsWith('/magasins/') ? pathname.split('/')[2] : DEFAULT_STORE;

  return (
    <header className="flex h-(--header-height) shrink-0 items-center gap-2 border-b bg-background transition-[width,height] ease-linear">
      <div className="flex w-full flex-wrap items-center gap-2 px-4 lg:px-6">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mx-2 data-[orientation=vertical]:h-4" />
        <h1 className="text-base font-semibold">{titleFor(pathname)}</h1>
        {run && <StatusBadge status={run.status} />}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={role}
            onValueChange={(v) => {
              if (v === 'logisticien') router.push(hrefWithRun('/logistique'));
              if (v === 'directeur') router.push(hrefWithRun(`/magasins/${currentStore}`));
            }}
            aria-label="Rôle"
          >
            <ToggleGroupItem value="logisticien" className={ON}>
              Logisticien
            </ToggleGroupItem>
            <ToggleGroupItem value="directeur" className={ON}>
              Directeur de magasin
            </ToggleGroupItem>
          </ToggleGroup>
          {role === 'directeur' && (
            <Select
              value={currentStore}
              onValueChange={(store) => router.push(hrefWithRun(`/magasins/${store}`))}
            >
              <SelectTrigger size="sm" className="w-28" aria-label="Magasin">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATES.map((state) => (
                  <SelectGroup key={state}>
                    <SelectLabel>{STATE_LABELS[state]}</SelectLabel>
                    {STORES_BY_STATE[state].map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          )}
          <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
          <Badge
            variant="outline"
            title="M5 ne contient que des ventes : le stock de départ est généré"
          >
            Stock simulé
          </Badge>
          {IS_MOCK && (
            <Badge
              variant="outline"
              className="border-watch/40 bg-watch/10 text-watch"
              title="NEXT_PUBLIC_API_URL non défini ou NEXT_PUBLIC_MOCK=1"
            >
              Données factices
            </Badge>
          )}
          {!IS_MOCK &&
            Object.entries(run?.stages ?? {}).map(([stage, mode]) => (
              <Badge
                key={stage}
                variant="outline"
                className={
                  mode === 'real'
                    ? 'border-reliable/40 bg-reliable/10 text-reliable'
                    : 'border-watch/40 bg-watch/10 text-watch'
                }
                title={
                  mode === 'real'
                    ? 'Étape branchée sur le vrai moteur'
                    : 'Étape de démonstration côté moteur : son contenu n’est pas une donnée réelle'
                }
              >
                {STAGE_LABELS[stage] ?? stage} : {mode === 'real' ? 'réel' : 'démonstration'}
              </Badge>
            ))}
        </div>
      </div>
    </header>
  );
}
