import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function POST(request: Request, context: { params: Promise<{ name: string }> }) {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) {
    return NextResponse.json(
      { error: { code: 'unauthorized', message: 'Sign in to hire a verified observer.' } },
      { status: 401, headers: { 'cache-control': 'no-store' } },
    );
  }
  const { name } = await context.params;
  if (name.length < 3 || name.length > 255 || name.includes('/')) {
    return NextResponse.json(
      { error: { code: 'invalid_name', message: 'Enter a valid ENS name.' } },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    );
  }
  try {
    const body = await request.text();
    if (body.length > 8192) {
      return NextResponse.json(
        { error: { code: 'payload_too_large', message: 'Observer hire request is too large.' } },
        { status: 413, headers: { 'cache-control': 'no-store' } },
      );
    }
    const response = await fetch(
      `${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}/v1/observers/${encodeURIComponent(name)}/hire`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body,
        cache: 'no-store',
      },
    );
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  } catch {
    return NextResponse.json(
      { error: { code: 'api_unavailable', message: 'Observer hire service is unavailable. Retry when the API is reachable.' } },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
}
