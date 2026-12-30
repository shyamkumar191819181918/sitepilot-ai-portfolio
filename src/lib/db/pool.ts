import { Pool, type PoolConfig } from 'pg';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';
import { logger } from '@/lib/utils/logger';

let poolPromise: Promise<Pool> | null = null;
let webhookPoolPromise: Promise<Pool> | null = null;
let connectorInstance: Connector | null = null;

async function getConnector(): Promise<Connector> {
  if (!connectorInstance) {
    connectorInstance = new Connector();
  }
  return connectorInstance;
}

async function buildPoolConfig(role: 'app' | 'webhook'): Promise<PoolConfig> {
  const env = getServerEnv();

  if (env.USE_CLOUD_SQL_CONNECTOR) {
    const dbUser = role === 'webhook' ? env.CLOUD_SQL_WEBHOOK_DB_USER : env.CLOUD_SQL_DB_USER;
    const dbPassword =
      role === 'webhook' ? env.CLOUD_SQL_WEBHOOK_DB_PASSWORD : env.CLOUD_SQL_DB_PASSWORD;
    if (
      !env.CLOUD_SQL_INSTANCE_CONNECTION_NAME ||
      !env.CLOUD_SQL_DB_NAME ||
      !dbUser ||
      !dbPassword
    ) {
      throw new AppError(
        500,
        'DATABASE_CONFIG_ERROR',
        `Cloud SQL Connector configuration is incomplete for ${role} role.`
      );
    }

    const connector = await getConnector();
    const ipType =
      env.CLOUD_SQL_IP_TYPE === 'PRIVATE'
        ? IpAddressTypes.PRIVATE
        : IpAddressTypes.PUBLIC;

    const clientOpts = await connector.getOptions({
      instanceConnectionName: env.CLOUD_SQL_INSTANCE_CONNECTION_NAME,
      ipType,
    });

    return {
      ...clientOpts,
      user: dbUser,
      password: dbPassword,
      database: env.CLOUD_SQL_DB_NAME,
      max: role === 'webhook' ? Math.min(5, env.DATABASE_POOL_MAX) : env.DATABASE_POOL_MAX,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };
  }

  const connectionString = role === 'webhook' ? env.DATABASE_WEBHOOK_URL : env.DATABASE_URL;
  if (!connectionString) {
    throw new AppError(
      503,
      role === 'webhook' ? 'WEBHOOK_DATABASE_UNAVAILABLE' : 'DATABASE_UNAVAILABLE',
      `Database connection is not configured for ${role} role.`
    );
  }

  return {
    connectionString,
    max: role === 'webhook' ? Math.min(5, env.DATABASE_POOL_MAX) : env.DATABASE_POOL_MAX,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ...(env.DATABASE_SSL ? { ssl: { rejectUnauthorized: true } } : {}),
  };
}

export async function getDbPool(): Promise<Pool> {
  if (!poolPromise) {
    poolPromise = (async () => {
      const config = await buildPoolConfig('app');
      const pool = new Pool(config);
      pool.on('error', (err) => {
        logger.error('pg_pool_idle_error', { message: err.message });
      });
      return pool;
    })().catch((err) => {
      poolPromise = null;
      throw err;
    });
  }
  return poolPromise;
}

/**
 * Dedicated least-privilege pool strictly for the `sitepilot_webhook` PostgreSQL role.
 * Never used for user-initiated requests.
 */
export async function getWebhookDbPool(): Promise<Pool> {
  if (!webhookPoolPromise) {
    webhookPoolPromise = (async () => {
      const config = await buildPoolConfig('webhook');
      const pool = new Pool(config);
      pool.on('error', (err) => {
        logger.error('pg_webhook_pool_idle_error', { message: err.message });
      });
      return pool;
    })().catch((err) => {
      webhookPoolPromise = null;
      throw err;
    });
  }
  return webhookPoolPromise;
}

export async function closeDbPool(): Promise<void> {
  const currentApp = poolPromise;
  const currentWebhook = webhookPoolPromise;
  poolPromise = null;
  webhookPoolPromise = null;

  if (currentApp) {
    const pool = await currentApp.catch(() => null);
    if (pool) await pool.end();
  }
  if (currentWebhook) {
    const pool = await currentWebhook.catch(() => null);
    if (pool) await pool.end();
  }
  if (connectorInstance) {
    connectorInstance.close();
    connectorInstance = null;
  }
}

export async function checkDatabaseHealth(): Promise<{ ok: boolean; latencyMs?: number }> {
  const start = Date.now();
  try {
    const pool = await getDbPool();
    await pool.query('SELECT 1');
    return { ok: true, latencyMs: Date.now() - start };
  } catch {
    return { ok: false };
  }
}
