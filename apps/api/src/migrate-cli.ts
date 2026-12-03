import { createPool } from './db.js';
import { migrate } from './migrate.js';

const pool = createPool();
try {
  await migrate(pool);
  console.info('AgentSeal database migrations applied.');
} finally {
  await pool.end();
}
