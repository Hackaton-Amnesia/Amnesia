'use client';

// Derives a DecisionStory from data the app already serves (run, trace graph, forecast, dept items).
// Exported so the map / graph views can show short summaries (e.g. on hover).

import { useQueries } from '@tanstack/react-query';
import { useMemo } from 'react';

import { useRunContext } from '@/components/providers/run-context';
import { queryKeys, useForecast, useTraceGraph } from '@/hooks/queries';
import * as api from '@/lib/api';
import { STATES, STORES_BY_STATE, deptOfItem, isDeptId, stateOfStore } from '@/lib/constants';
import type { Action, Run } from '@/lib/types';

import {
  buildAlternatives,
  buildChecks,
  buildHeadline,
  buildKeyFacts,
  buildShortHeadline,
  buildHumanDecision,
  buildSteps,
  seriesIdOf,
  targetStore,
  type StoreItemLookup,
} from './story';
import type { DecisionStory } from './types';

export interface DecisionStoryState {
  story: DecisionStory | null;
  run: Run | undefined;
  /** Run still loading (action not resolvable yet). */
  isLoading: boolean;
  error: Error | null;
  /** True once the run is loaded but the action id is not in it. */
  notFound: boolean;
}

function storesOfState(action: Action | undefined): string[] {
  if (!action) return [];
  const state = stateOfStore(targetStore(action));
  return STATES.includes(state) ? STORES_BY_STATE[state] : [];
}

/** Full state (loading / error / not found + story), used by the inspector. */
export function useDecisionStoryState(actionId: string | null): DecisionStoryState {
  const { run, runId, isLoading, error } = useRunContext();
  const action = actionId ? run?.actions.find((a) => a.action_id === actionId) : undefined;

  const trace = useTraceGraph(action ? runId : null);
  const forecast = useForecast(action ? runId : null, action ? seriesIdOf(action) : null);

  const dept = action ? deptOfItem(action.payload.item_id) : '';
  const stores = storesOfState(action);
  const deptOk = isDeptId(dept);
  const itemQueries = useQueries({
    queries: stores.map((store) => ({
      queryKey: queryKeys.deptItems(runId ?? '', store, dept),
      queryFn: () => api.getDeptItems(runId as string, store, dept),
      enabled: !!runId && deptOk,
    })),
  });

  const itemId = action?.payload.item_id;
  const storesKey = stores.join(',');
  // useQueries returns a new array each render: key the memo on the data it carries.
  const itemsSig = itemQueries
    .map((q) => `${q.dataUpdatedAt}:${q.isLoading}:${q.isError}`)
    .join('|');
  const items = useMemo(() => {
    const out: Record<string, StoreItemLookup> = {};
    stores.forEach((s, i) => {
      const qr = itemQueries[i];
      out[s] = {
        loading: deptOk && !!qr?.isLoading,
        error: !deptOk || !!qr?.isError,
        item: qr?.data?.items.find((it) => it.item_id === itemId),
      };
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsSig, itemId, storesKey, deptOk]);

  const story = useMemo<DecisionStory | null>(() => {
    if (!action) return null;
    const inputs = {
      action,
      run,
      trace: { data: trace.data, loading: trace.isLoading, error: trace.isError },
      forecast: { data: forecast.data, loading: forecast.isLoading, error: forecast.isError },
      items,
    };
    const humanDecision = buildHumanDecision(action);
    const key = buildKeyFacts(inputs);
    return {
      action,
      headline: buildHeadline(action),
      shortHeadline: buildShortHeadline(action),
      keyFacts: key.facts,
      stockoutDays: key.stockoutDays,
      metrics: key.metrics,
      agent: action.payload.proposed_by,
      steps: buildSteps(inputs, humanDecision),
      checks: buildChecks(inputs),
      alternatives: buildAlternatives(inputs, stores),
      humanDecision,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    action,
    run,
    trace.data,
    trace.isLoading,
    trace.isError,
    forecast.data,
    forecast.isLoading,
    forecast.isError,
    items,
  ]);

  return {
    story,
    run,
    isLoading: !!actionId && !run && isLoading,
    error: error ?? null,
    notFound: !!actionId && !!run && !action,
  };
}

/** The story of one decision, or null (closed, loading, unknown action). */
export function useDecisionStory(actionId: string | null): DecisionStory | null {
  return useDecisionStoryState(actionId).story;
}
