import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function GET(request: Request, context: { params: Promise<{ sessionId: string }> }) {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) return NextResponse.json({ error: { code: 'unauthorized', message: 'Sign in to view evidence events.' } }, { status: 401, headers: { 'cache-control': 'no-store' } });
  const { sessionId } = await context.params;
  try {
    const url = new URL(`/v1/evidence/${encodeURIComponent(sessionId)}/events`, process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000');
    const afterSequence = new URL(request.url).searchParams.get('afterSequence');
    if (afterSequence) url.searchParams.set('afterSequence', afterSequence);
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId }, cache: 'no-store' });
    return new NextResponse(await response.text(), { status: response.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: { code: 'api_unavailable', message: 'Evidence events are unavailable. Retry when the API is reachable.' } }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}
