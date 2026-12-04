import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function GET() {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try {
    const response = await fetch(`${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}/v1/auth/me`, {
      headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId }, cache: 'no-store',
    });
    return new NextResponse(await response.text(), { status: response.status, headers: { 'content-type': 'application/json' } });
  } catch {
    return NextResponse.json({ error: 'api_unavailable' }, { status: 503 });
  }
}
