import { forwardApi } from '../../../../../lib/server-api';
export async function POST(request: Request, { params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) return Response.json({ error: { code: 'invalid_task', message: 'Task ID is invalid.' } }, { status: 400 });
  return forwardApi(request, `/v1/tasks/${taskId}/cancel`, 'POST');
}
