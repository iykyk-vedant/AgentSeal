import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function forwardApi(request: Request, path: string, method: string) {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) return NextResponse.json({ error: { code: 'unauthorized', message: 'Sign in to access workspace data.' } }, { status: 401, headers: { 'cache-control': 'no-store' } });
  if (method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return NextResponse.json({ error: { code: 'invalid_origin', message: 'The workspace request was rejected.' } }, { status: 403 });
  }
  const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await request.text() : undefined;
  try {
    const incomingUrl = new URL(request.url);
    const query = path.endsWith('/events') ? incomingUrl.search : '';
    const upstream = await fetch(`${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}${path}${query}`, {
      method, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId,
        ...(body ? { 'content-type': request.headers.get('content-type') ?? 'application/json' } : {}),
        ...(request.headers.get('idempotency-key') ? { 'idempotency-key': request.headers.get('idempotency-key')! } : {}),
        ...(request.headers.get('last-event-id') ? { 'last-event-id': request.headers.get('last-event-id')! } : {}),
      }, ...(body ? { body } : {}), cache: 'no-store',
    });
    const contentType = upstream.headers.get('content-type') ?? 'application/json';
    return new NextResponse(upstream.body, { status: upstream.status, headers: { 'content-type': contentType, 'cache-control': 'no-store', ...(contentType.startsWith('text/event-stream') ? { 'x-accel-buffering': 'no' } : {}) } });
  } catch {
    return NextResponse.json({ error: { code: 'api_unavailable', message: 'Workspace services are unavailable. Retry when the API is reachable.' } }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}
