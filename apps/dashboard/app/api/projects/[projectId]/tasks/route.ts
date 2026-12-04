import { forwardApi } from '../../../../../lib/server-api';
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) return Response.json({ error: { code: 'invalid_project', message: 'Project ID is invalid.' } }, { status: 400 });
  return forwardApi(request, `/v1/projects/${projectId}/tasks`, 'POST');
}
