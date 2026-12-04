import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function POST() {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (token) {
    try {
      await fetch(`${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}/v1/auth/logout`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, ...(tenantId ? { 'x-tenant-id': tenantId } : {}) }, cache: 'no-store',
      });
    } catch { /* The local browser session is still cleared when the API is offline. */ }
  }
  const response = NextResponse.json({ ok: true });
  response.cookies.delete('agentseal_session');
  response.cookies.delete('agentseal_tenant');
  return response;
}
