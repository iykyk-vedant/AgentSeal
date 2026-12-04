import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';

export async function POST(request: NextRequest) {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) return NextResponse.json({ error: { code: 'unauthorized', message: 'Sign in to verify a payment receipt.' } }, { status: 401, headers: { 'cache-control': 'no-store' } });
  try {
    const body = await request.text();
    if (body.length > 4096) return NextResponse.json({ error: { code: 'payload_too_large', message: 'Receipt verification input is too large.' } }, { status: 413, headers: { 'cache-control': 'no-store' } });
    const origin = process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000';
    const response = await fetch(origin + '/v1/deposits/verify', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'x-tenant-id': tenantId, 'content-type': 'application/json' },
      body,
      cache: 'no-store',
    });
    return new NextResponse(await response.text(), { status: response.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: { code: 'api_unavailable', message: 'Receipt verification is unavailable. No credits were added.' } }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}
