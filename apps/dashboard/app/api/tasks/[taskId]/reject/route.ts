import { forwardApi } from '../../../../../lib/server-api';

export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) {
    return Response.json({ error: { code: 'invalid_task_id', message: 'Task ID is invalid.' } }, { status: 400, headers: { 'cache-control': 'no-store' } });
  }
  return forwardApi(request, `/v1/tasks/${encodeURIComponent(taskId)}/reject`, 'POST');
}
