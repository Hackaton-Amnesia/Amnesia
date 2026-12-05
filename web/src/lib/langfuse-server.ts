import 'server-only';

// Server-only Langfuse Cloud client (public API v2/v3). Keys come from server env vars
// LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY / LANGFUSE_BASE_URL and never leave the server:
// the browser only talks to the route handlers under src/app/api/langfuse/**.
// Never log the keys or the Authorization header.

import {
  IO_MAX_CHARS,
  assignAgents,
  sessionKind,
  isGeneration,
  isToolObservation,
  sessionUrl,
  traceUrl,
  type LfMetricRow,
  type LfMetricsDimension,
  type LfObservation,
  type LfScore,
  type LfSession,
} from '@/components/langfuse/model';

// ---------------------------------------------------------------------------
// Config & errors
// ---------------------------------------------------------------------------

interface LangfuseConfig {
  baseUrl: string;
  authHeader: string;
}

export class LangfuseNotConfiguredError extends Error {
  constructor() {
    super('langfuse_not_configured');
  }
}

export class LangfuseUpstreamError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export class LangfuseBadRequestError extends Error {}

function getConfig(): LangfuseConfig {
  const pk = process.env.LANGFUSE_PUBLIC_KEY;
  const sk = process.env.LANGFUSE_SECRET_KEY;
  const base = process.env.LANGFUSE_BASE_URL || 'https://cloud.langfuse.com';
  if (!pk || !sk) throw new LangfuseNotConfiguredError();
  return {
    baseUrl: base.replace(/\/+$/, ''),
    authHeader: `Basic ${Buffer.from(`${pk}:${sk}`).toString('base64')}`,
  };
}

export function langfuseBaseUrl(): string {
  return getConfig().baseUrl;
}

/** Maps an error to a JSON Response (503 not configured, 400 bad request, 502 upstream). */
export function langfuseErrorResponse(err: unknown): Response {
  if (err instanceof LangfuseNotConfiguredError) {
    return Response.json({ error: 'langfuse_not_configured' }, { status: 503 });
  }
  if (err instanceof LangfuseBadRequestError) {
    return Response.json({ error: 'bad_request', message: err.message }, { status: 400 });
  }
  if (err instanceof LangfuseUpstreamError) {
    return Response.json(
      { error: 'langfuse_upstream_error', status: err.status, message: err.message },
      { status: err.status === 429 ? 429 : 502 },
    );
  }
  const message = err instanceof Error ? err.message : 'unknown error';
  return Response.json({ error: 'langfuse_error', message }, { status: 500 });
}

async function lfGet<T>(path: string, params?: Record<string, string | undefined>): Promise<T> {
  const cfg = getConfig();
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== '') qs.set(k, v);
  const url = `${cfg.baseUrl}${path}${qs.size ? `?${qs.toString()}` : ''}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Authorization: cfg.authHeader, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new LangfuseUpstreamError(504, `Langfuse injoignable (${e instanceof Error ? e.name : 'erreur réseau'})`);
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = (await res.json()) as { message?: string; error?: string };
      msg = body.message ?? body.error ?? msg;
    } catch {
      /* not JSON */
    }
    throw new LangfuseUpstreamError(res.status, `Langfuse ${res.status} sur ${path}: ${String(msg).slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Project (memoized: the project id never changes for a key pair)
// ---------------------------------------------------------------------------

let projectCache: { id: string; name: string; at: number } | null = null;

export async function getProject(): Promise<{ projectId: string; name: string; baseUrl: string }> {
  const baseUrl = langfuseBaseUrl();
  if (!projectCache || Date.now() - projectCache.at > 3_600_000) {
    const res = await lfGet<{ data: { id: string; name: string }[] }>('/api/public/projects');
    const p = res.data?.[0];
    if (!p) throw new LangfuseUpstreamError(404, 'Aucun projet Langfuse pour ces clés');
    projectCache = { id: p.id, name: p.name, at: Date.now() };
  }
  return { projectId: projectCache.id, name: projectCache.name, baseUrl };
}

async function getProjectIdSafe(): Promise<string | null> {
  try {
    return (await getProject()).projectId;
  } catch (e) {
    if (e instanceof LangfuseNotConfiguredError) throw e;
    return null;
  }
}

// ---------------------------------------------------------------------------
// Time window
// ---------------------------------------------------------------------------

const DAY = 86_400_000;

export function parseWindow(
  from: string | null,
  to: string | null,
  defaultDays: number,
): { from: string; to: string } {
  const toD = to ? new Date(to) : new Date(Date.now() + 3_600_000);
  const fromD = from ? new Date(from) : new Date(toD.getTime() - defaultDays * DAY);
  if (Number.isNaN(toD.getTime()) || Number.isNaN(fromD.getTime())) {
    throw new LangfuseBadRequestError('from/to doivent être des dates ISO 8601');
  }
  return { from: fromD.toISOString(), to: toD.toISOString() };
}

// ---------------------------------------------------------------------------
// Observations
// ---------------------------------------------------------------------------

interface RawObservation {
  id: string;
  traceId: string;
  parentObservationId?: string | null;
  type: string;
  name?: string | null;
  startTime: string;
  endTime?: string | null;
  level?: string | null;
  statusMessage?: string | null;
  sessionId?: string | null;
  isRootObservation?: boolean;
  model?: string | null;
  modelParameters?: Record<string, unknown> | null;
  inputUsage?: number | null;
  outputUsage?: number | null;
  totalUsage?: number | null;
  inputCost?: number | null;
  outputCost?: number | null;
  totalCost?: number | null;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown> | null;
}

interface ObservationsQuery {
  sessionId?: string | null;
  traceId?: string | null;
  from: string;
  to: string;
  fields: string;
  maxPages?: number;
}

/** All pages of GET /api/public/v2/observations, merged (cursor pagination). */
async function fetchRawObservations(q: ObservationsQuery): Promise<{ data: RawObservation[]; truncated: boolean }> {
  const filter: { type: string; column: string; operator: string; value: string }[] = [];
  if (q.sessionId) filter.push({ type: 'string', column: 'sessionId', operator: '=', value: q.sessionId });
  if (q.traceId) filter.push({ type: 'string', column: 'traceId', operator: '=', value: q.traceId });
  const maxPages = q.maxPages ?? 20;
  const data: RawObservation[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const res = await lfGet<{ data: RawObservation[]; meta?: { cursor?: string | null } }>(
      '/api/public/v2/observations',
      {
        limit: '1000',
        fields: q.fields,
        fromStartTime: q.from,
        toStartTime: q.to,
        filter: filter.length ? JSON.stringify(filter) : undefined,
        cursor,
      },
    );
    data.push(...(res.data ?? []));
    cursor = res.meta?.cursor ?? undefined;
    pages += 1;
  } while (cursor && pages < maxPages);
  return { data, truncated: Boolean(cursor) };
}

function truncateIo(v: unknown): { text: string | null; truncated: boolean } {
  if (v === undefined || v === null || v === '') return { text: null, truncated: false };
  let text: string;
  if (typeof v === 'string') {
    // Langfuse often stores JSON as a string: pretty-print it when possible.
    try {
      const parsed: unknown = JSON.parse(v);
      text = typeof parsed === 'object' && parsed !== null ? JSON.stringify(parsed, null, 2) : v;
    } catch {
      text = v;
    }
  } else {
    try {
      text = JSON.stringify(v, null, 2);
    } catch {
      text = String(v);
    }
  }
  if (text.length <= IO_MAX_CHARS) return { text, truncated: false };
  return { text: `${text.slice(0, IO_MAX_CHARS)}…`, truncated: true };
}

/** Drops SDK noise (and the public key echoed by the OTel scope) from metadata. */
function cleanMetadata(m: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!m) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) {
    if (k.startsWith('scope.') || k.startsWith('resourceAttributes.')) continue;
    if (/key|secret|token|password|authorization/i.test(k)) continue;
    out[k] = typeof v === 'string' && v.length > 500 ? `${v.slice(0, 500)}…` : v;
  }
  return Object.keys(out).length ? out : null;
}

function num(v: number | null | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function numOrNull(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalize(raw: RawObservation[], base: string, projectId: string | null): LfObservation[] {
  const agents = assignAgents(
    raw.map((o) => ({ id: o.id, parentObservationId: o.parentObservationId ?? null, type: o.type, name: o.name ?? '' })),
  );
  return raw.map((o) => {
    const start = new Date(o.startTime).getTime();
    const end = o.endTime ? new Date(o.endTime).getTime() : NaN;
    const inp = truncateIo(o.input);
    const out = truncateIo(o.output);
    return {
      id: o.id,
      traceId: o.traceId,
      parentObservationId: o.parentObservationId ?? null,
      type: o.type,
      name: o.name ?? '(sans nom)',
      startTime: o.startTime,
      endTime: o.endTime ?? null,
      latencyMs: Number.isFinite(end) && Number.isFinite(start) ? Math.max(end - start, 0) : null,
      level: o.level ?? 'DEFAULT',
      statusMessage: o.statusMessage || null,
      sessionId: o.sessionId || null,
      isRootObservation: Boolean(o.isRootObservation),
      model: o.model || null,
      modelParameters: o.modelParameters && Object.keys(o.modelParameters).length ? o.modelParameters : null,
      inputTokens: num(o.inputUsage),
      outputTokens: num(o.outputUsage),
      totalTokens: num(o.totalUsage) || num(o.inputUsage) + num(o.outputUsage),
      inputCost: numOrNull(o.inputCost),
      outputCost: numOrNull(o.outputCost),
      totalCost: numOrNull(o.totalCost),
      input: inp.text,
      output: out.text,
      inputTruncated: inp.truncated,
      outputTruncated: out.truncated,
      metadata: cleanMetadata(o.metadata),
      agent: agents.get(o.id) ?? null,
      url: projectId ? traceUrl(base, projectId, o.traceId, o.id) : null,
    };
  });
}

export async function getObservations(q: {
  sessionId?: string | null;
  traceId?: string | null;
  from: string;
  to: string;
}): Promise<{ observations: LfObservation[]; traceIds: string[]; truncated: boolean; projectId: string | null; sessionUrl: string | null }> {
  const base = langfuseBaseUrl();
  const [{ data, truncated }, projectId] = await Promise.all([
    fetchRawObservations({ ...q, fields: 'core,basic,usage,io,model,metadata' }),
    getProjectIdSafe(),
  ]);
  const observations = normalize(data, base, projectId).sort((a, b) => a.startTime.localeCompare(b.startTime));
  const traceIds = [...new Set(observations.map((o) => o.traceId))];
  return {
    observations,
    traceIds,
    truncated,
    projectId,
    sessionUrl: projectId && q.sessionId ? sessionUrl(base, projectId, q.sessionId) : null,
  };
}

export async function getTraceIdsOfSession(sessionId: string, from: string, to: string): Promise<string[]> {
  const { data } = await fetchRawObservations({ sessionId, from, to, fields: 'core', maxPages: 10 });
  return [...new Set(data.map((o) => o.traceId))];
}

// ---------------------------------------------------------------------------
// Sessions (distinct sessionId over a window, aggregated from v2 observations)
// ---------------------------------------------------------------------------

export async function getSessions(from: string, to: string): Promise<{ sessions: LfSession[]; truncated: boolean }> {
  const base = langfuseBaseUrl();
  const [{ data, truncated }, projectId] = await Promise.all([
    fetchRawObservations({ from, to, fields: 'core,basic,usage,model', maxPages: 20 }),
    getProjectIdSafe(),
  ]);
  interface Acc {
    s: LfSession;
    traces: Set<string>;
    agents: Set<string>;
    roots: Set<string>;
    models: Set<string>;
  }
  const map = new Map<string, Acc>();
  for (const o of data) {
    const key = o.sessionId || '';
    const end = o.endTime ?? o.startTime;
    let acc = map.get(key);
    if (!acc) {
      acc = {
        s: {
          sessionId: key,
          kind: sessionKind(key),
          firstTime: o.startTime,
          lastTime: end,
          nObservations: 0,
          nTraces: 0,
          traceIds: [],
          nGenerations: 0,
          nTools: 0,
          totalCost: 0,
          inputTokens: 0,
          outputTokens: 0,
          agents: [],
          rootNames: [],
          models: [],
          errors: 0,
          url: projectId && key ? sessionUrl(base, projectId, key) : null,
        },
        traces: new Set(),
        agents: new Set(),
        roots: new Set(),
        models: new Set(),
      };
      map.set(key, acc);
    }
    const s = acc.s;
    const name = o.name ?? '';
    s.nObservations += 1;
    if (o.startTime < s.firstTime) s.firstTime = o.startTime;
    if (end > s.lastTime) s.lastTime = end;
    acc.traces.add(o.traceId);
    if (o.type === 'AGENT' && name) acc.agents.add(name);
    if (o.isRootObservation && name) acc.roots.add(name);
    if (o.model) acc.models.add(o.model);
    if (isGeneration({ type: o.type, name })) s.nGenerations += 1;
    if (isToolObservation({ type: o.type, name })) s.nTools += 1;
    if (o.level === 'ERROR') s.errors += 1;
    s.totalCost += num(o.totalCost);
    s.inputTokens += num(o.inputUsage);
    s.outputTokens += num(o.outputUsage);
  }
  const sessions = [...map.values()].map(({ s, traces, agents, roots, models }) => ({
    ...s,
    traceIds: [...traces],
    nTraces: traces.size,
    agents: [...agents].sort(),
    rootNames: [...roots].sort(),
    models: [...models].sort(),
  }));
  sessions.sort((a, b) => b.lastTime.localeCompare(a.lastTime));
  return { sessions, truncated };
}

// ---------------------------------------------------------------------------
// Scores (v3)
// ---------------------------------------------------------------------------

interface RawScore {
  id: string;
  name: string;
  value?: number | string | boolean | null;
  stringValue?: string | null;
  dataType: string;
  timestamp: string;
  source?: string | null;
  comment?: string | null;
  traceId?: string | null;
  observationId?: string | null;
  sessionId?: string | null;
  subject?: { kind?: string; id?: string; traceId?: string } | null;
}

function normalizeScore(r: RawScore): LfScore {
  const kind = r.subject?.kind?.toLowerCase();
  return {
    id: r.id,
    name: r.name,
    value: r.value ?? r.stringValue ?? null,
    dataType: r.dataType,
    timestamp: r.timestamp,
    source: r.source ?? null,
    comment: r.comment ?? null,
    traceId: r.traceId ?? r.subject?.traceId ?? (kind === 'trace' ? (r.subject?.id ?? null) : null),
    observationId: r.observationId ?? (kind === 'observation' ? (r.subject?.id ?? null) : null),
    sessionId: r.sessionId ?? (kind === 'session' ? (r.subject?.id ?? null) : null),
  };
}

async function fetchScorePages(params: Record<string, string>, maxPages = 10): Promise<RawScore[]> {
  const out: RawScore[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const res = await lfGet<{ data: RawScore[]; meta?: { cursor?: string | null } }>('/api/public/v3/scores', {
      ...params,
      limit: '100',
      fields: 'details,subject',
      cursor,
    });
    out.push(...(res.data ?? []));
    cursor = res.meta?.cursor ?? undefined;
    pages += 1;
  } while (cursor && pages < maxPages);
  return out;
}

/** Scores of a set of traces (v3 `traceId` = comma list, OR-ed) + scores attached to the session. */
export async function getScores(q: { traceIds: string[]; sessionId?: string | null }): Promise<LfScore[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < q.traceIds.length; i += 40) chunks.push(q.traceIds.slice(i, i + 40));
  const results = await Promise.all([
    ...chunks.map((c) => fetchScorePages({ traceId: c.join(',') })),
    q.sessionId ? fetchScorePages({ sessionId: q.sessionId }) : Promise.resolve([] as RawScore[]),
  ]);
  const byId = new Map<string, LfScore>();
  for (const r of results.flat()) byId.set(r.id, normalizeScore(r));
  return [...byId.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

// ---------------------------------------------------------------------------
// Metrics (v2)
// ---------------------------------------------------------------------------

const DIMENSION_FIELD: Record<LfMetricsDimension, string> = {
  name: 'name',
  type: 'type',
  model: 'providedModelName',
};

const MEASURES = [
  { measure: 'count', aggregation: 'count' },
  { measure: 'totalCost', aggregation: 'sum' },
  { measure: 'inputTokens', aggregation: 'sum' },
  { measure: 'outputTokens', aggregation: 'sum' },
  { measure: 'totalTokens', aggregation: 'sum' },
  { measure: 'latency', aggregation: 'p95' },
  { measure: 'latency', aggregation: 'avg' },
];

type RawMetricRow = Record<string, string | number | null>;

function metricRow(r: RawMetricRow, keyField: string | null): LfMetricRow {
  const n = (k: string) => numOrNull(r[k] as number | string | null) ?? 0;
  return {
    key: keyField ? ((r[keyField] as string | null) ?? null) : null,
    count: n('count_count'),
    totalCost: n('sum_totalCost'),
    inputTokens: n('sum_inputTokens'),
    outputTokens: n('sum_outputTokens'),
    totalTokens: n('sum_totalTokens'),
    p95LatencyMs: numOrNull(r.p95_latency as number | null),
    avgLatencyMs: numOrNull(r.avg_latency as number | null),
  };
}

export async function getMetrics(q: {
  dimension: LfMetricsDimension;
  sessionId?: string | null;
  traceId?: string | null;
  from: string;
  to: string;
}): Promise<{ rows: LfMetricRow[]; totals: LfMetricRow | null }> {
  const filters: { column: string; operator: string; value: string; type: string }[] = [];
  if (q.sessionId) filters.push({ column: 'sessionId', operator: '=', value: q.sessionId, type: 'string' });
  if (q.traceId) filters.push({ column: 'traceId', operator: '=', value: q.traceId, type: 'string' });
  const field = DIMENSION_FIELD[q.dimension];
  const base = { view: 'observations', metrics: MEASURES, filters, fromTimestamp: q.from, toTimestamp: q.to };
  const [byDim, total] = await Promise.all([
    lfGet<{ data: RawMetricRow[] }>('/api/public/v2/metrics', {
      query: JSON.stringify({ ...base, dimensions: [{ field }] }),
    }),
    lfGet<{ data: RawMetricRow[] }>('/api/public/v2/metrics', {
      query: JSON.stringify({ ...base, dimensions: [] }),
    }),
  ]);
  const rows = (byDim.data ?? []).map((r) => metricRow(r, field)).sort((a, b) => b.count - a.count);
  const t = total.data?.[0];
  return { rows, totals: t ? metricRow(t, null) : null };
}
