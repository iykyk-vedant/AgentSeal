import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';

const NO_STORE = { 'cache-control': 'no-store' };
const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };

export async function GET() {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) {
    return NextResponse.json(
      { error: { code: 'unauthorized', message: 'Sign in to access operating economics.' } },
      { status: 401, headers: NO_STORE },
    );
  }
  try {
    const origin = process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000';
    const response = await fetch(`${origin}/v1/admin/economics`, {
      headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId },
      cache: 'no-store',
    });
    return new NextResponse(await response.text(), { status: response.status, headers: JSON_HEADERS });
  } catch {
    return NextResponse.json(
      { error: { code: 'api_unavailable', message: 'Operating economics data is unavailable. Retry when the API is reachable.' } },
      { status: 503, headers: NO_STORE },
    );
  }
}

export async function POST(request: NextRequest) {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) {
    return NextResponse.json(
      { error: { code: 'unauthorized', message: 'Sign in to perform operator economics actions.' } },
      { status: 401, headers: NO_STORE },
    );
  }
  try {
    const rawBody = await request.text();
    if (rawBody.length > 8192) {
      return NextResponse.json(
        { error: { code: 'payload_too_large', message: 'Economics request payload is too large.' } },
        { status: 413, headers: NO_STORE },
      );
    }
    let parsed: { action?: unknown; payload?: unknown };
    try {
      parsed = JSON.parse(rawBody) as { action?: unknown; payload?: unknown };
    } catch {
      return NextResponse.json(
        { error: { code: 'validation_error', message: 'Request body must be valid JSON.' } },
        { status: 400, headers: NO_STORE },
      );
    }

    const targetMap: Record<string, string> = {
      purchase: '/v1/admin/economics/purchases',
      'working-capital': '/v1/admin/economics/working-capital',
      commitment: '/v1/admin/economics/commitments',
    };
    const action = typeof parsed.action === 'string' ? parsed.action : 'purchase';
    const targetPath = targetMap[action];
    if (!targetPath) {
      return NextResponse.json(
        { error: { code: 'invalid_action', message: 'Unsupported operating economics action.' } },
        { status: 400, headers: NO_STORE },
      );
    }

    const forwardBody = JSON.stringify(parsed.payload ?? {});
    const origin = process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000';
    const response = await fetch(`${origin}${targetPath}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'x-tenant-id': tenantId,
        'content-type': 'application/json',
      },
      body: forwardBody,
      cache: 'no-store',
    });
    return new NextResponse(await response.text(), { status: response.status, headers: JSON_HEADERS });
  } catch {
    return NextResponse.json(
      { error: { code: 'api_unavailable', message: 'Operating economics action could not reach the API.' } },
      { status: 503, headers: NO_STORE },
    );
  }
}
