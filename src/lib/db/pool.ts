import { Pool, type PoolConfig } from 'pg';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';
import { logger } from '@/lib/utils/logger';

let poolPromise: Promise<Pool> | null = null;
let connectorInstance: Connector | null = null;

async function buildPoolConfig(): Promise<PoolConfig> {
  const env = getServerEnv();

  if (env.USE_CLOUD_SQL_CONNECTOR) {
    if (
      !env.CLOUD_SQL_INSTANCE_CONNECTION_NAME ||
      !env.CLOUD_SQL_DB_NAME ||
      !env.CLOUD_SQL_DB_USER ||
      !env.CLOUD_SQL_DB_PASSWORD
    ) {
      throw new AppError(
        500,
        'DATABASE_CONFIG_ERROR',
        'Cloud SQL Connector configuration is incomplete.'
      );
    }

    connectorInstance = new Connector();
    const ipType =
      env.CLOUD_SQL_IP_TYPE === 'PRIVATE'
        ? IpAddressTypes.PRIVATE
        : IpAddressTypes.PUBLIC;

    const clientOpts = await connectorInstance.getOptions({
      instanceConnectionName: env.CLOUD_SQL_INSTANCE_CONNECTION_NAME,
      ipType,
    });

    return {
      ...clientOpts,
      user: env.CLOUD_SQL_DB_USER,
      password: env.CLOUD_SQL_DB_PASSWORD,
      database: env.CLOUD_SQL_DB_NAME,
      max: env.DATABASE_POOL_MAX,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };
  }

  if (!env.DATABASE_URL) {
    throw new AppError(
      503,
      'DATABASE_UNAVAILABLE',
      'Database connection is not configured.'
    );
  }

  return {
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ...(env.DATABASE_SSL ? { ssl: { rejectUnauthorized: true } } : {}),
  };
}

export async function getDbPool(): Promise<Pool> {
  if (!poolPromise) {
    poolPromise = (async () => {
      const config = await buildPoolConfig();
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

export async function closeDbPool(): Promise<void> {
  const current = poolPromise;
  poolPromise = null;
  if (current) {
    const pool = await current.catch(() => null);
    if (pool) {
      await pool.end();
    }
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
