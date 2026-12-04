import type { Pool } from 'pg';
import { ApiError } from '../errors.js';

export type TaskState = 'QUEUED' | 'RUNNING' | 'FROZEN' | 'REVIEW_REQUIRED' | 'APPROVED' | 'REJECTED' | 'FAILED' | 'CANCELLED';

export interface TransitionTaskInput {
  tenantId: string;
  taskId: string;
  expectedState: TaskState;
  nextState: TaskState;
  actorUserId: string;
}

const transitions: Record<TaskState, readonly TaskState[]> = {
  QUEUED: ['RUNNING', 'CANCELLED'],
  RUNNING: ['FROZEN', 'REVIEW_REQUIRED', 'FAILED', 'CANCELLED'],
  FROZEN: ['REVIEW_REQUIRED', 'REJECTED', 'FAILED', 'CANCELLED'],
  REVIEW_REQUIRED: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: [],
  REJECTED: [],
  FAILED: [],
  CANCELLED: [],
};

export function isAllowedTransition(from: TaskState, to: TaskState): boolean {
  return transitions[from].includes(to);
}

export async function transitionTask(input: TransitionTaskInput, pool: Pool): Promise<{
  changed: boolean;
  task?: { id: string; tenantId: string; projectId: string; state: TaskState; version: number; updatedAt: Date };
}> {
  if (!isAllowedTransition(input.expectedState, input.nextState)) {
    throw new ApiError(409, 'invalid_transition', `Transition from ${input.expectedState} to ${input.nextState} is not allowed.`);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE agentseal.tasks
          SET state = $4, version = version + 1, updated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND state = $3
        RETURNING id, tenant_id, project_id, state, version, updated_at`,
      [input.taskId, input.tenantId, input.expectedState, input.nextState],
    );
    if (updated.rows.length === 0) {
      await client.query('COMMIT');
      return { changed: false };
    }

    const row = updated.rows[0] as { id: string; tenant_id: string; project_id: string; state: TaskState; version: number; updated_at: Date };
    const payload = JSON.stringify({ from: input.expectedState, to: input.nextState, version: row.version });
    await client.query(
      `INSERT INTO agentseal.audit_events(id, tenant_id, actor_user_id, entity_type, entity_id, event_type, payload)
       VALUES (gen_random_uuid(), $1, $2, 'task', $3, 'task.state_changed', $4::jsonb)`,
      [input.tenantId, input.actorUserId, input.taskId, payload],
    );
    await client.query(
      `INSERT INTO agentseal.outbox_events(id, tenant_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES (gen_random_uuid(), $1, 'task', $2, 'task.state_changed', $3::jsonb)`,
      [input.tenantId, input.taskId, payload],
    );
    await client.query('COMMIT');
    return {
      changed: true,
      task: {
        id: row.id,
        tenantId: row.tenant_id,
        projectId: row.project_id,
        state: row.state,
        version: row.version,
        updatedAt: row.updated_at,
      },
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
