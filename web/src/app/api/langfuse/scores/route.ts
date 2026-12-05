// GET /api/langfuse/scores?sessionId=<run_id> | ?traceIds=a,b -> v3 scores of those traces
// (scores are attached to traces: the session's trace ids are resolved from its observations).

import { connection, type NextRequest } from 'next/server';

import type { LfScoresResponse } from '@/components/langfuse/model';
import {
  LangfuseBadRequestError,
  getScores,
  getTraceIdsOfSession,
  langfuseErrorResponse,
  parseWindow,
} from '@/lib/langfuse-server';

export async function GET(request: NextRequest) {
  await connection();
  try {
    const sp = request.nextUrl.searchParams;
    const sessionId = sp.get('sessionId');
    let traceIds = (sp.get('traceIds') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!sessionId && !traceIds.length) throw new LangfuseBadRequestError('sessionId ou traceIds requis');
    if (sessionId && !traceIds.length) {
      const { from, to } = parseWindow(sp.get('from'), sp.get('to'), 30);
      traceIds = await getTraceIdsOfSession(sessionId, from, to);
    }
    const scores = await getScores({ traceIds, sessionId });
    const body: LfScoresResponse = { scores, traceIds, fetchedAt: new Date().toISOString() };
    return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return langfuseErrorResponse(e);
  }
}
