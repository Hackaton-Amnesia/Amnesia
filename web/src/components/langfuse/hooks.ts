'use client';

// TanStack Query hooks for the live Langfuse explorer. They only call our own route handlers
// (/api/langfuse/*); the Langfuse keys stay on the server. Polls every 60 s while the tab is
// visible (TanStack pauses intervals in background tabs by default).

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import type {
  LfMetricsDimension,
  LfMetricsResponse,
  LfObservationsResponse,
  LfProjectResponse,
  LfScoresResponse,
  LfSessionsResponse,
} from './model';

export const LANGFUSE_POLL_MS = 60_000; // 15 s faisait dépasser le quota Langfuse (erreur 429) à plusieurs

export class LangfuseApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function isNotConfigured(err: unknown): boolean {
  return err instanceof LangfuseApiError && err.code === 'langfuse_not_configured';
}

async function getJson<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { cache: 'no-store' });
  } catch {
    throw new LangfuseApiError(0, 'network', 'Serveur injoignable');
  }
  if (!res.ok) {
    let code = 'http_error';
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      code = body.error ?? code;
      message = body.message ?? (code === 'langfuse_not_configured' ? 'Langfuse non configuré' : message);
    } catch {
      /* not JSON */
    }
    throw new LangfuseApiError(res.status, code, message);
  }
  return (await res.json()) as T;
}

const retry = (count: number, err: unknown) =>
  !(err instanceof LangfuseApiError && (err.status === 503 || err.status === 400)) && count < 1;

// Stop polling once Langfuse is known to be unconfigured.
const poll = (q: { state: { error: unknown } }): number | false => (isNotConfigured(q.state.error) ? false : LANGFUSE_POLL_MS);

const qs = (params: Record<string, string | null | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
  const s = sp.toString();
  return s ? `?${s}` : '';
};

export const langfuseKeys = {
  all: ['langfuse'] as const,
  project: () => ['langfuse', 'project'] as const,
  sessions: (from?: string, to?: string) => ['langfuse', 'sessions', from ?? null, to ?? null] as const,
  observations: (sessionId: string | null, traceId?: string | null) =>
    ['langfuse', 'observations', sessionId, traceId ?? null] as const,
  scores: (sessionId: string | null) => ['langfuse', 'scores', sessionId] as const,
  metrics: (sessionId: string | null, dimension: LfMetricsDimension) =>
    ['langfuse', 'metrics', sessionId, dimension] as const,
};

export function useLangfuseProject() {
  return useQuery({
    queryKey: langfuseKeys.project(),
    queryFn: () => getJson<LfProjectResponse>('/api/langfuse/project'),
    staleTime: Infinity,
    retry,
  });
}

export function useLangfuseSessions(window?: { from?: string; to?: string }) {
  return useQuery({
    queryKey: langfuseKeys.sessions(window?.from, window?.to),
    queryFn: () => getJson<LfSessionsResponse>(`/api/langfuse/sessions${qs({ from: window?.from, to: window?.to })}`),
    refetchInterval: poll,
    retry,
  });
}

/** Observations of a session (sessionId = run_id) or of a single trace. */
export function useLangfuseObservations(sessionId: string | null, traceId?: string | null) {
  return useQuery({
    queryKey: langfuseKeys.observations(sessionId, traceId),
    queryFn: () => getJson<LfObservationsResponse>(`/api/langfuse/observations${qs({ sessionId, traceId })}`),
    enabled: Boolean(sessionId || traceId),
    refetchInterval: poll,
    retry,
  });
}

export function useLangfuseScores(sessionId: string | null) {
  return useQuery({
    queryKey: langfuseKeys.scores(sessionId),
    queryFn: () => getJson<LfScoresResponse>(`/api/langfuse/scores${qs({ sessionId })}`),
    enabled: Boolean(sessionId),
    refetchInterval: poll,
    retry,
  });
}

export function useLangfuseMetrics(sessionId: string | null, dimension: LfMetricsDimension = 'name') {
  return useQuery({
    queryKey: langfuseKeys.metrics(sessionId, dimension),
    queryFn: () => getJson<LfMetricsResponse>(`/api/langfuse/metrics${qs({ sessionId, dimension })}`),
    enabled: Boolean(sessionId),
    refetchInterval: poll,
    retry,
  });
}

/** Refetches every Langfuse query now (refresh button). */
export function useLangfuseRefresh() {
  const qc = useQueryClient();
  return useCallback(() => qc.refetchQueries({ queryKey: langfuseKeys.all, type: 'active' }), [qc]);
}
