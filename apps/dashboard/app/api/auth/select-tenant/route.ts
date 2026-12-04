import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  if (!token) return NextResponse.json({ error: 'Sign in before choosing an organization.' }, { status: 401 });
  let tenantId: unknown;
  try { tenantId = (await request.json() as { tenantId?: unknown }).tenantId; } catch { return NextResponse.json({ error: 'Choose a valid organization.' }, { status: 400 }); }
  if (typeof tenantId !== 'string' || !uuid.test(tenantId)) return NextResponse.json({ error: 'Choose a valid organization.' }, { status: 400 });
  try {
    const verified = await fetch(`${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}/v1/auth/me`, {
      headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId }, cache: 'no-store',
    });
    if (!verified.ok) return NextResponse.json({ error: 'That organization is not available to this account.' }, { status: verified.status });
    const response = NextResponse.json({ tenantId });
    response.cookies.set('agentseal_tenant', tenantId, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 43200 });
    return response;
  } catch {
    return NextResponse.json({ error: 'The authentication service is unavailable. Try again.' }, { status: 503 });
  }
}
