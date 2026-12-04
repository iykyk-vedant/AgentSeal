import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function GET(_request: Request, context: { params: Promise<{ name: string }> }) {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) return NextResponse.json({ error: { code: 'unauthorized', message: 'Sign in to look up observer identities.' } }, { status: 401, headers: { 'cache-control': 'no-store' } });
  const { name } = await context.params;
  if (name.length < 3 || name.length > 255 || name.includes('/')) return NextResponse.json({ error: { code: 'invalid_name', message: 'Enter a valid ENS name.' } }, { status: 400, headers: { 'cache-control': 'no-store' } });
  try {
    const response = await fetch(`${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}/v1/observers/${encodeURIComponent(name)}`, {
      headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId },
      cache: 'no-store',
    });
    return new NextResponse(await response.text(), { status: response.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: { code: 'api_unavailable', message: 'ENS lookup is unavailable. Retry when the API is reachable.' } }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}
