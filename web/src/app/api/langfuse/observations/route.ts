// GET /api/langfuse/observations?sessionId=&traceId=&from=&to= -> all pages merged, io truncated
// to 2 KB (default window: last 30 days).

import { connection, type NextRequest } from 'next/server';

import type { LfObservationsResponse } from '@/components/langfuse/model';
import { LangfuseBadRequestError, getObservations, langfuseErrorResponse, parseWindow } from '@/lib/langfuse-server';

export async function GET(request: NextRequest) {
  await connection();
  try {
    const sp = request.nextUrl.searchParams;
    const sessionId = sp.get('sessionId');
    const traceId = sp.get('traceId');
    if (!sessionId && !traceId && !sp.get('from')) {
      throw new LangfuseBadRequestError('sessionId, traceId ou from requis');
    }
    const { from, to } = parseWindow(sp.get('from'), sp.get('to'), 30);
    const r = await getObservations({ sessionId, traceId, from, to });
    const body: LfObservationsResponse = {
      observations: r.observations,
      traceIds: r.traceIds,
      sessionId: sessionId ?? null,
      sessionUrl: r.sessionUrl,
      projectId: r.projectId,
      truncated: r.truncated,
      fetchedAt: new Date().toISOString(),
    };
    return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return langfuseErrorResponse(e);
  }
}
