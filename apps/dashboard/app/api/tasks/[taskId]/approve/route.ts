import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) return NextResponse.json({ error: { code: 'unauthorized', message: 'Sign in to approve a task.' } }, { status: 401, headers: { 'cache-control': 'no-store' } });
  const { taskId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) return NextResponse.json({ error: { code: 'invalid_task_id', message: 'Task ID is invalid.' } }, { status: 400, headers: { 'cache-control': 'no-store' } });
  try {
    const response = await fetch(`${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}/v1/tasks/${encodeURIComponent(taskId)}/approve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, 'content-type': 'application/json' },
      body: await request.text(),
      cache: 'no-store',
    });
    return new NextResponse(await response.text(), { status: response.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: { code: 'api_unavailable', message: 'Approval service is unavailable. Retry when the API is reachable.' } }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}
