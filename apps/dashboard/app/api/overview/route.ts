import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function GET() {
  const jar = await cookies();
  const token = jar.get('agentseal_session')?.value;
  const tenantId = jar.get('agentseal_tenant')?.value;
  if (!token || !tenantId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try {
    const headers = { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
    const [projectsResponse,walletResponse] = await Promise.all([
      fetch(`${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}/v1/projects`, { headers, cache: 'no-store' }),
      fetch(`${process.env.AGENTSEAL_API_ORIGIN ?? 'http://127.0.0.1:3000'}/v1/wallet`, { headers, cache: 'no-store' }),
    ]);
    if (!projectsResponse.ok) return new NextResponse(await projectsResponse.text(), { status: projectsResponse.status, headers: { 'content-type': 'application/json','cache-control':'no-store' } });
    const projects = await projectsResponse.json() as {projects?:unknown[]};
    const wallet = walletResponse.ok ? (await walletResponse.json() as {wallet?:unknown}).wallet ?? null : null;
    return NextResponse.json({ projects: projects.projects ?? [], wallet }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'api_unavailable' }, { status: 503 });
  }
}
