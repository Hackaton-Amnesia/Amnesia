// GET /api/langfuse/metrics?sessionId=&traceId=&from=&to=&dimension=name|type|model
// -> v2 metrics (count, cost, tokens, p95/avg latency) by dimension + totals.

import { connection, type NextRequest } from 'next/server';

import type { LfMetricsDimension, LfMetricsResponse } from '@/components/langfuse/model';
import { LangfuseBadRequestError, getMetrics, langfuseErrorResponse, parseWindow } from '@/lib/langfuse-server';

const DIMENSIONS: LfMetricsDimension[] = ['name', 'type', 'model'];

export async function GET(request: NextRequest) {
  await connection();
  try {
    const sp = request.nextUrl.searchParams;
    const dimension = (sp.get('dimension') ?? 'name') as LfMetricsDimension;
    if (!DIMENSIONS.includes(dimension)) throw new LangfuseBadRequestError('dimension = name | type | model');
    const sessionId = sp.get('sessionId');
    const traceId = sp.get('traceId');
    const { from, to } = parseWindow(sp.get('from'), sp.get('to'), sessionId || traceId ? 30 : 7);
    const { rows, totals } = await getMetrics({ dimension, sessionId, traceId, from, to });
    const body: LfMetricsResponse = { dimension, rows, totals, fetchedAt: new Date().toISOString() };
    return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return langfuseErrorResponse(e);
  }
}
