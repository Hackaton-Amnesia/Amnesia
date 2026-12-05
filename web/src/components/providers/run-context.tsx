'use client';

// Current run: `?run=<run_id>` in the URL wins; otherwise the latest run (GET /runs/latest).

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';

import { useLatestRun, useRun } from '@/hooks/queries';
import type { Run } from '@/lib/types';

interface RunContextValue {
  /** Run id in use (URL param, else latest run). Null while the latest run is loading. */
  runId: string | null;
  /** The run (polled every 2 s while active). */
  run: Run | undefined;
  isLoading: boolean;
  error: Error | null;
  /** Switches the current run by writing `?run=` (keeps the current path). */
  setRunId: (runId: string) => void;
  /** Builds an internal link that keeps `?run=` when it is set explicitly. */
  hrefWithRun: (path: string) => string;
}

const RunContext = createContext<RunContextValue | null>(null);

export function RunProvider({ children }: { children: ReactNode }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const urlRunId = searchParams.get('run');

  const latest = useLatestRun({ enabled: !urlRunId });
  const runId = urlRunId ?? latest.data?.run_id ?? null;
  const runQuery = useRun(runId);

  const setRunId = useCallback(
    (id: string) => {
      const sp = new URLSearchParams(searchParams.toString());
      sp.set('run', id);
      router.push(`${pathname}?${sp.toString()}`);
    },
    [router, pathname, searchParams],
  );

  const hrefWithRun = useCallback(
    (path: string) => (urlRunId ? `${path}?run=${encodeURIComponent(urlRunId)}` : path),
    [urlRunId],
  );

  const value = useMemo<RunContextValue>(
    () => ({
      runId,
      run: runQuery.data ?? (urlRunId ? undefined : latest.data),
      isLoading: (!urlRunId && latest.isLoading) || runQuery.isLoading,
      error: (latest.error as Error | null) ?? (runQuery.error as Error | null),
      setRunId,
      hrefWithRun,
    }),
    [runId, runQuery.data, runQuery.isLoading, runQuery.error, urlRunId, latest.data, latest.isLoading, latest.error, setRunId, hrefWithRun],
  );

  return <RunContext.Provider value={value}>{children}</RunContext.Provider>;
}

export function useRunContext(): RunContextValue {
  const ctx = useContext(RunContext);
  if (!ctx) throw new Error('useRunContext must be used inside <RunProvider>');
  return ctx;
}
