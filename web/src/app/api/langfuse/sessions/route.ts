// GET /api/langfuse/sessions?from=&to= -> distinct sessions aggregated from v2 observations
// (default window: last 14 days).

import { connection, type NextRequest } from 'next/server';

import type { LfSessionsResponse } from '@/components/langfuse/model';
import { getSessions, langfuseErrorResponse, parseWindow } from '@/lib/langfuse-server';

export async function GET(request: NextRequest) {
  await connection();
  try {
    const sp = request.nextUrl.searchParams;
    const { from, to } = parseWindow(sp.get('from'), sp.get('to'), 14);
    const { sessions, truncated } = await getSessions(from, to);
    const body: LfSessionsResponse = { sessions, from, to, truncated, fetchedAt: new Date().toISOString() };
    return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return langfuseErrorResponse(e);
  }
}
