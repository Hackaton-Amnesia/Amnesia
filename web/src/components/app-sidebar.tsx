'use client';

// Adapted from the shadcn `dashboard-01` block (app-sidebar + nav-main).
// Nav: Logistique · Carte · Graphe · Magasins (10 stores grouped by state) · Agents · Orchestrateur.

import {
  BotIcon,
  MapIcon,
  MessagesSquareIcon,
  NetworkIcon,
  StoreIcon,
  WorkflowIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type * as React from 'react';

import { useRunContext } from '@/components/providers/run-context';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from '@/components/ui/sidebar';
import { STATES, STATE_COLORS, STATE_LABELS, STORES_BY_STATE, STORE_INFO } from '@/lib/constants';

export function AppSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const pathname = usePathname();
  const { hrefWithRun, run } = useRunContext();

  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild className="data-[slot=sidebar-menu-button]:p-1.5!">
              <Link href={hrefWithRun('/logistique')}>
                {/* Repère de marque : cinq barres de stock aux couleurs du logo Mistral. */}
                <span aria-hidden className="flex h-5 items-end gap-0.5">
                  {[
                    ['var(--brand-1)', '45%'],
                    ['var(--brand-2)', '70%'],
                    ['var(--brand-3)', '100%'],
                    ['var(--brand-4)', '60%'],
                    ['var(--brand-5)', '35%'],
                  ].map(([color, height]) => (
                    <span key={color} className="w-1" style={{ background: color, height }} />
                  ))}
                </span>
                <span className="text-base font-semibold">Amnesia</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <p className="eyebrow px-2 text-sidebar-foreground/60">Tour de contrôle des stocks</p>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  tooltip="Logistique"
                  isActive={pathname.startsWith('/logistique')}
                >
                  <Link href={hrefWithRun('/logistique')}>
                    <NetworkIcon />
                    <span>Logistique</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  tooltip="Carte des décisions"
                  isActive={pathname.startsWith('/carte')}
                >
                  <Link href={hrefWithRun('/carte')}>
                    <MapIcon />
                    <span>Carte des décisions</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  tooltip="Graphe des décisions"
                  isActive={pathname.startsWith('/graphe')}
                >
                  <Link href={hrefWithRun('/graphe')}>
                    <WorkflowIcon />
                    <span>Graphe des décisions</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton tooltip="Magasins" isActive={pathname.startsWith('/magasins')}>
                  <StoreIcon />
                  <span>Magasins</span>
                </SidebarMenuButton>
                <SidebarMenuSub>
                  {STATES.flatMap((state) =>
                    STORES_BY_STATE[state].map((store) => (
                      <SidebarMenuSubItem key={store}>
                        <SidebarMenuSubButton
                          asChild
                          isActive={pathname.startsWith(`/magasins/${store}`)}
                        >
                          <Link href={hrefWithRun(`/magasins/${store}`)}>
                            <span
                              className="size-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: STATE_COLORS[state].hex,
                              }}
                              aria-hidden
                            />
                            <span className="truncate">{STORE_INFO[store].city}</span>
                            <span className="ml-auto font-mono text-[0.7rem] text-sidebar-foreground/50">
                              {store}
                            </span>
                            <span className="sr-only">{STATE_LABELS[state]}</span>
                          </Link>
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    )),
                  )}
                </SidebarMenuSub>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  tooltip="Agents"
                  isActive={pathname.startsWith('/agents')}
                >
                  <Link href={hrefWithRun('/agents')}>
                    <BotIcon />
                    <span>Agents</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  tooltip="Orchestrateur"
                  isActive={pathname.startsWith('/orchestrateur')}
                >
                  <Link href={hrefWithRun('/orchestrateur')}>
                    <MessagesSquareIcon />
                    <span>Orchestrateur</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarGroup className="p-0">
          <SidebarGroupLabel>Exécution</SidebarGroupLabel>
          <div className="num px-2 text-xs text-sidebar-foreground/60">
            {run ? (
              <>
                <div className="truncate">{run.run_id}</div>
                <div>Date rejouée : {run.as_of}</div>
              </>
            ) : (
              'Aucune exécution chargée'
            )}
          </div>
        </SidebarGroup>
      </SidebarFooter>
    </Sidebar>
  );
}
