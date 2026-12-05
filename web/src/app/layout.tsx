import type { Metadata } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import { Suspense, type CSSProperties } from 'react';

import { AppSidebar } from '@/components/app-sidebar';
import { Providers } from '@/components/providers/providers';
import { RunProvider } from '@/components/providers/run-context';
import { LoadingState } from '@/components/shared/states';
import { SiteHeader } from '@/components/site-header';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';

import './globals.css';

const geistSans = Geist({ variable: '--font-sans', subsets: ['latin'] });
const geistMono = Geist_Mono({ variable: '--font-mono', subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Amnesia — tour de contrôle des stocks',
  description: 'Prévisions Timestral, agents d’État et superviseur, décisions humaines.',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="fr" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full">
        <Providers>
          {/* RunProvider reads ?run= (useSearchParams): needs a Suspense boundary. */}
          <Suspense fallback={<LoadingState className="p-6" label="Chargement de l’exécution…" />}>
            <RunProvider>
              <SidebarProvider
                style={
                  {
                    '--sidebar-width': 'calc(var(--spacing) * 60)',
                    '--header-height': 'calc(var(--spacing) * 14)',
                  } as CSSProperties
                }
              >
                <AppSidebar variant="inset" />
                <SidebarInset>
                  <SiteHeader />
                  <div className="@container/main flex flex-1 flex-col gap-4 p-4 md:gap-6 md:p-6">
                    {children}
                  </div>
                </SidebarInset>
              </SidebarProvider>
            </RunProvider>
          </Suspense>
        </Providers>
      </body>
    </html>
  );
}
