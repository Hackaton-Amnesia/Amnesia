// GET /api/langfuse/project -> { projectId, name, baseUrl } (server-side proxy, keys never sent).
// No `runtime` export: cacheComponents is on, Node.js runtime is the default.

import { connection } from 'next/server';

import { getProject, langfuseErrorResponse } from '@/lib/langfuse-server';

export async function GET() {
  await connection();
  try {
    return Response.json(await getProject(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return langfuseErrorResponse(e);
  }
}
