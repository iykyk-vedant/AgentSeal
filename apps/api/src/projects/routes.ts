import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { authenticate } from '../auth/service.js';
import { ApiError, notFound } from '../errors.js';

const idSchema = z.string().uuid();
const projectSchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();

function eventId(): string { return randomUUID(); }
function nameHash(name: string): string { return createHash('sha256').update(name).digest('hex'); }

export function registerProjectRoutes(app: FastifyInstance, pool: Pool): void {
  app.get('/v1/projects', async (request) => {
    const principal = await authenticate(request, pool);
    const result = await pool.query(
      `SELECT p.id, p.tenant_id, p.name, p.created_by, p.created_at,
              s.id AS latest_snapshot_id, s.digest AS latest_snapshot_digest, s.created_at AS last_sync_at,
              EXISTS(SELECT 1 FROM agentseal.project_sync_tokens t WHERE t.project_id=p.id AND t.tenant_id=p.tenant_id AND t.revoked_at IS NULL AND t.expires_at>now()) AS cli_paired
         FROM agentseal.projects p
         LEFT JOIN LATERAL (
           SELECT id, digest, created_at FROM agentseal.snapshots
            WHERE project_id = p.id AND tenant_id = p.tenant_id
            ORDER BY created_at DESC, id DESC LIMIT 1
         ) s ON true
        WHERE p.tenant_id = $1 ORDER BY p.created_at DESC, p.id DESC`,
      [principal.tenantId],
    );
    return { projects: result.rows };
  });

  app.post('/v1/projects', async (request, reply) => {
    const principal = await authenticate(request, pool);
    if (!principal.roles.some((role) => role === 'owner' || role === 'developer')) throw new ApiError(403, 'forbidden', 'This role cannot create projects.');
    const input = projectSchema.parse(request.body);
    const id = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        'INSERT INTO agentseal.projects(id, tenant_id, name, created_by) VALUES ($1, $2, $3, $4) RETURNING id, tenant_id, name, created_by, created_at',
        [id, principal.tenantId, input.name, principal.userId],
      );
      await client.query(
        `INSERT INTO agentseal.audit_events(id, tenant_id, actor_user_id, entity_type, entity_id, event_type, payload)
         VALUES ($1, $2, $3, 'project', $4, 'project.created', $5::jsonb)`,
        [eventId(), principal.tenantId, principal.userId, id, JSON.stringify({ name_sha256: nameHash(input.name) })],
      );
      await client.query(
        `INSERT INTO agentseal.outbox_events(id, tenant_id, aggregate_type, aggregate_id, event_type, payload)
         VALUES ($1, $2, 'project', $3, 'project.created', $4::jsonb)`,
        [eventId(), principal.tenantId, id, JSON.stringify({ projectId: id })],
      );
      await client.query('COMMIT');
      return reply.code(201).send({ project: result.rows[0] });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.get('/v1/projects/:projectId', async (request) => {
    const principal = await authenticate(request, pool);
    const { projectId } = z.object({ projectId: idSchema }).parse(request.params);
    const result = await pool.query(
      `SELECT p.id, p.tenant_id, p.name, p.created_by, p.created_at,
              s.id AS latest_snapshot_id, s.digest AS latest_snapshot_digest, s.created_at AS last_sync_at,
              EXISTS(SELECT 1 FROM agentseal.project_sync_tokens t WHERE t.project_id=p.id AND t.tenant_id=p.tenant_id AND t.revoked_at IS NULL AND t.expires_at>now()) AS cli_paired
         FROM agentseal.projects p
         LEFT JOIN LATERAL (
           SELECT id, digest, created_at FROM agentseal.snapshots
            WHERE project_id = p.id AND tenant_id = p.tenant_id
            ORDER BY created_at DESC, id DESC LIMIT 1
         ) s ON true
        WHERE p.id = $1 AND p.tenant_id = $2`,
      [projectId, principal.tenantId],
    );
    if (result.rows.length === 0) throw notFound();
    return { project: result.rows[0] };
  });
}
