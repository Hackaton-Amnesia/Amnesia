'use client';

// React Query hooks over lib/api.ts. All views should go through these.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import * as api from '@/lib/api';
import { ACTIVE_RUN_STATUSES, isAwaitingHuman } from '@/lib/constants';
import type {
  AgentModel,
  CreateRunRequest,
  Decision,
  ForecastHorizon,
  Run,
  StateId,
} from '@/lib/types';

export const queryKeys = {
  run: (runId: string) => ['run', runId] as const,
  latestRun: ['run', 'latest'] as const,
  forecast: (runId: string, seriesId: string, horizon: ForecastHorizon) =>
    ['forecast', runId, seriesId, horizon] as const,
  graph: (runId: string, state?: StateId, deptId?: string) =>
    ['graph', runId, state ?? 'all', deptId ?? 'all'] as const,
  store: (runId: string, storeId: string, deptId?: string) =>
    ['store', runId, storeId, deptId ?? 'all'] as const,
  deptItems: (runId: string, storeId: string, deptId: string) =>
    ['deptItems', runId, storeId, deptId] as const,
  agents: (runId: string) => ['agents', runId] as const,
  traceGraph: (runId: string) => ['traceGraph', runId] as const,
  agentThread: (actionId: string) => ['agentThread', actionId] as const,
  agentInstructions: (agent: string) => ['agentInstructions', agent] as const,
};

/** True while the backend is working (forecasting / state_planning / supervising). */
export function isRunActive(run: Pick<Run, 'status'> | undefined): boolean {
  return !!run && ACTIVE_RUN_STATUSES.includes(run.status);
}

/** docs/API.md: poll GET /runs/{id} every second while the backend works. */
const POLL_MS = 1000;
/** Pendant un arrêt humain : poll lent, pour qu'une décision prise sur un autre poste apparaisse. */
const AWAITING_POLL_MS = 4000;

function runPollInterval(run: Pick<Run, 'status'> | undefined): number | false {
  if (isRunActive(run)) return POLL_MS;
  return run && isAwaitingHuman(run.status) ? AWAITING_POLL_MS : false;
}

/** GET /runs/{id}, polled every second while the backend works, every 4 s while awaiting a human. */
export function useRun(runId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.run(runId ?? ''),
    queryFn: () => api.getRun(runId as string),
    enabled: !!runId,
    refetchInterval: (q) => runPollInterval(q.state.data),
  });
}

/** GET /runs/latest */
export function useLatestRun(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.latestRun,
    queryFn: api.getLatestRun,
    enabled: options.enabled ?? true,
    refetchInterval: (q) => runPollInterval(q.state.data),
  });
}

/** GET /runs/{id}/forecast */
export function useForecast(
  runId: string | null | undefined,
  seriesId: string | null | undefined,
  horizon: ForecastHorizon = 28,
) {
  return useQuery({
    queryKey: queryKeys.forecast(runId ?? '', seriesId ?? '', horizon),
    queryFn: () => api.getForecast(runId as string, seriesId as string, horizon),
    enabled: !!runId && !!seriesId,
    staleTime: Infinity,
  });
}

/** Re-poll graph-like data while the run is active, so it follows status changes. */
function useRunPolling(runId: string | null | undefined) {
  const run = useRun(runId);
  return isRunActive(run.data) ? POLL_MS : false;
}

/** GET /runs/{id}/graph?state=&dept_id= */
export function useFlowGraph(
  runId: string | null | undefined,
  filters: api.FlowGraphFilters = {},
) {
  const refetchInterval = useRunPolling(runId);
  return useQuery({
    queryKey: queryKeys.graph(runId ?? '', filters.state, filters.dept_id),
    queryFn: () => api.getFlowGraph(runId as string, filters),
    enabled: !!runId,
    refetchInterval,
  });
}

/** GET /runs/{id}/stores/{store_id}?dept_id= */
export function useStoreSummary(
  runId: string | null | undefined,
  storeId: string | null | undefined,
  deptId?: string,
) {
  const refetchInterval = useRunPolling(runId);
  return useQuery({
    queryKey: queryKeys.store(runId ?? '', storeId ?? '', deptId),
    queryFn: () => api.getStoreSummary(runId as string, storeId as string, deptId),
    enabled: !!runId && !!storeId,
    refetchInterval,
  });
}

/** GET /runs/{id}/stores/{store_id}/depts/{dept_id} */
export function useDeptItems(
  runId: string | null | undefined,
  storeId: string | null | undefined,
  deptId: string | null | undefined,
) {
  return useQuery({
    queryKey: queryKeys.deptItems(runId ?? '', storeId ?? '', deptId ?? ''),
    queryFn: () => api.getDeptItems(runId as string, storeId as string, deptId as string),
    enabled: !!runId && !!storeId && !!deptId,
  });
}

/** GET /runs/{id}/agents — polled while the run is active or an agent is running. */
export function useAgentCalls(runId: string | null | undefined) {
  const runPoll = useRunPolling(runId);
  return useQuery({
    queryKey: queryKeys.agents(runId ?? ''),
    queryFn: () => api.getAgentCalls(runId as string),
    enabled: !!runId,
    refetchInterval: (q) =>
      runPoll || q.state.data?.some((c) => c.status === 'running' || c.status === 'queued')
        ? POLL_MS
        : false,
  });
}

/** GET /runs/{id}/trace-graph */
export function useTraceGraph(runId: string | null | undefined) {
  const refetchInterval = useRunPolling(runId);
  return useQuery({
    queryKey: queryKeys.traceGraph(runId ?? ''),
    queryFn: () => api.getTraceGraph(runId as string),
    enabled: !!runId,
    refetchInterval,
  });
}

/** POST /runs. Returns {run_id}; callers usually then call setRunId(run_id) from useRunContext. */
export function useCreateRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateRunRequest) => api.createRun(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.latestRun }),
  });
}

/**
 * POST /actions/{id}/decision. Invalidates the run and every derived view (graph, stores,
 * agents, trace) so all screens reflect the new action status and run status.
 */
export function useDecision(runId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ actionId, decision }: { actionId: string; decision: Decision }) =>
      api.postDecision(actionId, decision),
    // onSettled : même en erreur (ex. 409 « déjà décidée » ailleurs), on recharge l'exécution.
    onSettled: () => invalidateRun(qc, runId),
  });
}

/** POST /runs/{id}/agents/{agent}/rerun */
export function useRerunAgent(runId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ agent, model }: { agent: string; model: AgentModel }) =>
      api.rerunAgent(runId as string, agent, model),
    onSuccess: () => invalidateRun(qc, runId),
  });
}

function invalidateRun(qc: ReturnType<typeof useQueryClient>, runId: string | null | undefined) {
  if (!runId) return qc.invalidateQueries();
  return Promise.all(
    (['run', 'graph', 'store', 'agents', 'traceGraph'] as const).map((k) =>
      qc.invalidateQueries({ queryKey: [k, runId] }),
    ),
  ).then(() => qc.invalidateQueries({ queryKey: queryKeys.latestRun }));
}

// --- Steering (issue #5): conversation with the agent, revisions, standing instructions ---

/** GET /actions/{id}/messages. A NotAvailableError (real API) is not retried. */
export function useAgentThread(actionId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.agentThread(actionId ?? ''),
    queryFn: () => api.getAgentThread(actionId as string),
    enabled: !!actionId,
    retry: (count, err) => !api.isNotAvailableError(err) && count < 2,
  });
}

/**
 * POST /actions/{id}/messages. Refreshes every thread (a revised action shares its thread) and,
 * when the agent produced a revised proposal, the run and every derived view (graph, agents…).
 */
export function useSendAgentMessage(runId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ actionId, text, by }: { actionId: string; text: string; by: string }) =>
      api.sendAgentMessage(actionId, text, by),
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ['agentThread'] });
      if (res.revised_action_id) await invalidateRun(qc, runId);
    },
  });
}

/** POST /actions/{id}/decision {decision: "revise"} (direct revision, without a chat reply). */
export function useReviseAction(runId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ actionId, instruction, by }: { actionId: string; instruction: string; by: string }) =>
      api.reviseAction(actionId, instruction, by),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['agentThread'] });
      await invalidateRun(qc, runId);
    },
  });
}

/** GET /agents/{agent}/instructions */
export function useAgentInstructions(agent: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.agentInstructions(agent ?? ''),
    queryFn: () => api.getAgentInstructions(agent as string),
    enabled: !!agent,
    retry: (count, err) => !api.isNotAvailableError(err) && count < 2,
  });
}

/** PUT /agents/{agent}/instructions */
export function usePutAgentInstructions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ agent, text, by }: { agent: string; text: string; by: string }) =>
      api.putAgentInstructions(agent, text, by),
    onSuccess: (data) => qc.setQueryData(queryKeys.agentInstructions(data.agent), data),
  });
}
