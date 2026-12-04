import { NextResponse } from 'next/server';

export async function POST(request: Request) {
  let input: unknown;
  try { input = await request.json(); } catch { return NextResponse.json({ error: 'invalid_request' }, { status: 400 }); }
  try {
    const response = await fetch(`${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), cache: 'no-store',
    });
    const body = await response.json() as { sessionToken?: string; expiresInSeconds?: number; memberships?: unknown[]; error?: { message?: string } };
    if (!response.ok || !body.sessionToken) return NextResponse.json({ error: body.error?.message ?? 'Sign in failed.' }, { status: response.status });
    const result = NextResponse.json({ memberships: body.memberships ?? [] });
    result.cookies.set('agentseal_session', body.sessionToken, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: body.expiresInSeconds ?? 43200 });
    const memberships = body.memberships as Array<{ tenant_id?: string }> | undefined;
    if (memberships?.length === 1 && memberships[0]?.tenant_id) {
      result.cookies.set('agentseal_tenant', memberships[0].tenant_id, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: body.expiresInSeconds ?? 43200 });
    }
    return result;
  } catch {
    return NextResponse.json({ error: 'The authentication service is unavailable. Try again.' }, { status: 503 });
  }
}
