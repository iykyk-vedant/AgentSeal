import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

const apiOrigin = process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000';

async function forward(request: Request, method: 'GET' | 'POST') {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) return NextResponse.json({ error: { code: 'unauthorized', message: 'Sign in to access projects.' } }, { status: 401 });
  if (method === 'POST') {
    const requestOrigin = request.headers.get('origin');
    if (requestOrigin && requestOrigin !== new URL(request.url).origin) return NextResponse.json({ error: { code: 'invalid_origin', message: 'The project request was rejected.' } }, { status: 403 });
  }
  try {
    const body = method === 'POST' ? await request.text() : undefined;
    const response = await fetch(`${apiOrigin}/v1/projects`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body } : {}), cache: 'no-store',
    });
    return new NextResponse(await response.text(), { status: response.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: { code: 'api_unavailable', message: 'Projects are unavailable. Retry when the API is reachable.' } }, { status: 503 });
  }
}

export function GET(request: Request) { return forward(request, 'GET'); }
export function POST(request: Request) { return forward(request, 'POST'); }
