import type { Metadata } from 'next';
import { Inter, Space_Mono } from 'next/font/google';
import { Suspense, type CSSProperties } from 'react';

import { AppSidebar } from '@/components/app-sidebar';
import { Providers } from '@/components/providers/providers';
import { RunProvider } from '@/components/providers/run-context';
import { LoadingState } from '@/components/shared/states';
import { SiteHeader } from '@/components/site-header';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';

import './globals.css';

// Faces are tokens in globals.css (--font-display / --font-outlier) built on these variables.
// Inter et Space Mono sont les deux polices libres du site de Mistral (sa police de titrage est propriétaire).
const inter = Inter({ variable: '--font-inter', subsets: ['latin'] });
const spaceMono = Space_Mono({
  variable: '--font-space-mono',
  subsets: ['latin'],
  weight: ['400', '700'],
});

export const metadata: Metadata = {
  title: 'Amnesia — tour de contrôle des stocks',
  description: 'Prévisions Timestral, agents d’État et superviseur, décisions humaines.',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="fr" className={`${inter.variable} ${spaceMono.variable} h-full antialiased`}>
      <body className="min-h-full">
        <Providers>
          {/* RunProvider reads ?run= (useSearchParams): needs a Suspense boundary. */}
          <Suspense fallback={<LoadingState className="p-6" label="Chargement de l’exécution…" />}>
            <RunProvider>
              <SidebarProvider
                style={
                  {
                    '--sidebar-width': 'calc(var(--spacing) * 64)',
                    '--header-height': 'calc(var(--spacing) * 14)',
                  } as CSSProperties
                }
              >
                <AppSidebar variant="sidebar" />
                <SidebarInset>
                  <div className="brand-strip" aria-hidden />
                  <SiteHeader />
                  <div className="@container/main mx-auto flex w-full max-w-(--container) flex-1 flex-col gap-6 p-4 md:gap-8 md:px-8 md:py-6">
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
