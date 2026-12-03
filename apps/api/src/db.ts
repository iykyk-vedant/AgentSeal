import { Pool } from 'pg';
import type { PoolConfig } from 'pg';
import { isIP } from 'node:net';

export function buildPoolConfig(connectionString: string, hostAddress?: string): PoolConfig {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the PostgreSQL protocol.');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const address = hostAddress?.trim() || undefined;
  const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(host);
  const sslMode = url.searchParams.get('sslmode');
  const channelBinding = url.searchParams.get('channel_binding');
  if (!isLoopback && !['require', 'verify-ca', 'verify-full'].includes(sslMode ?? '')) {
    throw new Error('Remote PostgreSQL connections must require TLS.');
  }
  if (address && (isLoopback || isIP(address) === 0)) {
    throw new Error('DATABASE_HOSTADDR must be an IP address for a remote PostgreSQL connection.');
  }

  const dbSecret = decodeURIComponent(url.password);
  const config: PoolConfig = {
    host: address ?? host,
    port: url.port ? Number(url.port) : 5432,
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: dbSecret,
    ...(isLoopback ? {} : {
      ssl: { rejectUnauthorized: true, ...(address ? { servername: host } : {}) },
      enableChannelBinding: channelBinding === 'require',
    }),
    application_name: 'agentseal-api',
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
  };
  const supportedOptions = new Set(['options', 'statement_timeout', 'idle_in_transaction_session_timeout', 'keepalives', 'keepalives_idle']);
  for (const [key, value] of url.searchParams) {
    if (key === 'sslmode' || key === 'channel_binding') continue;
    if (!supportedOptions.has(key)) throw new Error(`Unsupported PostgreSQL connection option: ${key}`);
    (config as unknown as Record<string, unknown>)[key] = value;
  }
  return config;
}

export function createPool(connectionString = process.env.DATABASE_URL): Pool {
  if (!connectionString) throw new Error('DATABASE_URL is required.');
  return new Pool(buildPoolConfig(connectionString, process.env.DATABASE_HOSTADDR));
}
