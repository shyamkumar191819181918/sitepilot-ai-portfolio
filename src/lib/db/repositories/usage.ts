import type { PoolClient } from 'pg';
import type { UsageSummary } from '@/types/domain';
import {
  assertActiveProfile,
  assertClientRlsIdentity,
  withVerifiedUserTransaction,
} from '@/lib/db/guards';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';
import {
  assertSafePositiveInteger,
  getUtcDateString,
  isValidUtcDateString,
} from '@/lib/utils/numeric';

export type QuotaKind = 'scan' | 'ai';

function assertValidQuotaArgs(
  periodDate: string,
  amount: number,
  limit: number
): void {
  if (!isValidUtcDateString(periodDate)) {
    throw new AppError(400, 'INVALID_DATE', 'Period date must be a valid YYYY-MM-DD UTC date.');
  }
  assertSafePositiveInteger(amount, 'amount');
  assertSafePositiveInteger(limit, 'limit');
}

/**
 * Atomically consumes daily scan or AI quota using a conditional PostgreSQL upsert.
 * Never performs read-then-increment.
 */
export async function consumeDailyQuotaAtomic(
  client: PoolClient,
  uid: string,
  kind: QuotaKind,
  options: {
    periodDate?: string;
    amount: number;
    limit: number;
  }
): Promise<{ used: number; limit: number; remaining: number }> {
  const verifiedUid = await assertClientRlsIdentity(client, uid);
  const periodDate = options.periodDate ?? getUtcDateString();
  assertValidQuotaArgs(periodDate, options.amount, options.limit);

  if (options.amount > options.limit) {
    throw new AppError(
      429,
      kind === 'scan' ? 'SCAN_QUOTA_EXCEEDED' : 'AI_QUOTA_EXCEEDED',
      `Requested ${kind} amount (${options.amount}) exceeds the daily limit (${options.limit}).`
    );
  }

  const column = kind === 'scan' ? 'scan_count' : 'ai_request_count';
  const initScan = kind === 'scan' ? options.amount : 0;
  const initAi = kind === 'ai' ? options.amount : 0;

  const res = await client.query<{ used: number }>(
    `INSERT INTO usage_limits (owner_uid, period_date, scan_count, ai_request_count)
     VALUES ($1, $2::date, $3, $4)
     ON CONFLICT (owner_uid, period_date) DO UPDATE
       SET ${column} = usage_limits.${column} + $5
       WHERE usage_limits.${column} + $5 <= $6
     RETURNING ${column} AS used`,
    [verifiedUid, periodDate, initScan, initAi, options.amount, options.limit]
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      429,
      kind === 'scan' ? 'SCAN_QUOTA_EXCEEDED' : 'AI_QUOTA_EXCEEDED',
      kind === 'scan'
        ? `Insufficient daily scan credits remaining (daily limit: ${options.limit}).`
        : `Daily AI request quota reached (daily limit: ${options.limit}).`
    );
  }

  return {
    used: row.used,
    limit: options.limit,
    remaining: Math.max(0, options.limit - row.used),
  };
}

/**
 * Distributed fixed-window burst rate limiter backed by PostgreSQL.
 * Enforces e.g. 5 scan creation/rescan requests per user per 60 seconds
 * consistently across all application instances.
 */
export async function consumeBurstRateLimitAtomic(
  uid: string,
  bucketName: string,
  options?: {
    limit?: number;
    windowSeconds?: number;
    now?: Date;
    client?: PoolClient;
  }
): Promise<{ allowed: boolean; count: number; limit: number; retryAfterSeconds: number }> {
  const env = getServerEnv();
  const limit = assertSafePositiveInteger(options?.limit ?? env.SCAN_BURST_LIMIT, 'burstLimit');
  const windowSeconds = assertSafePositiveInteger(
    options?.windowSeconds ?? env.SCAN_BURST_WINDOW_SECONDS,
    'windowSeconds'
  );
  const now = options?.now ?? new Date();
  const windowMs = windowSeconds * 1000;
  const windowStartMs = Math.floor(now.getTime() / windowMs) * windowMs;
  const windowStart = new Date(windowStartMs);
  const expiresAt = new Date(windowStartMs + windowMs * 2);
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((windowStartMs + windowMs - now.getTime()) / 1000)
  );

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });
      const bucketKey = `${bucketName}:${verifiedUid}`;

      const res = await tx.query<{ request_count: number }>(
        `INSERT INTO rate_limit_buckets (bucket_key, window_start, owner_uid, request_count, expires_at)
         VALUES ($1, $2, $3, 1, $4)
         ON CONFLICT (bucket_key, window_start) DO UPDATE
           SET request_count = rate_limit_buckets.request_count + 1
           WHERE rate_limit_buckets.request_count < $5
         RETURNING request_count`,
        [bucketKey, windowStart.toISOString(), verifiedUid, expiresAt.toISOString(), limit]
      );

      // Opportunistic expired bucket cleanup scoped to owner
      await tx.query(
        `DELETE FROM rate_limit_buckets WHERE owner_uid = $1 AND expires_at < $2::timestamptz`,
        [verifiedUid, now.toISOString()]
      );

      const row = res.rows[0];
      if (!row) {
        return {
          allowed: false,
          count: limit,
          limit,
          retryAfterSeconds,
        };
      }

      return {
        allowed: true,
        count: row.request_count,
        limit,
        retryAfterSeconds,
      };
    },
    { client: options?.client }
  );
}

export async function consumeAiQuota(
  uid: string,
  amount = 1,
  client?: PoolClient
): Promise<{ used: number; limit: number; remaining: number }> {
  const env = getServerEnv();
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });
      return consumeDailyQuotaAtomic(tx, verifiedUid, 'ai', {
        amount,
        limit: env.DAILY_AI_QUOTA,
      });
    },
    { client }
  );
}

export async function getUsageSummary(
  uid: string,
  periodDate: string = getUtcDateString(),
  client?: PoolClient
): Promise<UsageSummary> {
  if (!isValidUtcDateString(periodDate)) {
    throw new AppError(400, 'INVALID_DATE', 'Period date must be a valid YYYY-MM-DD UTC date.');
  }
  const env = getServerEnv();

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const res = await tx.query<{ scan_count: number; ai_request_count: number }>(
        `SELECT scan_count, ai_request_count
         FROM usage_limits
         WHERE owner_uid = $1 AND period_date = $2::date`,
        [verifiedUid, periodDate]
      );

      const scanCount = res.rows[0]?.scan_count ?? 0;
      const aiRequestCount = res.rows[0]?.ai_request_count ?? 0;

      return {
        periodDate,
        scanCount,
        scanLimit: env.DAILY_SCAN_QUOTA,
        scanRemaining: Math.max(0, env.DAILY_SCAN_QUOTA - scanCount),
        aiRequestCount,
        aiLimit: env.DAILY_AI_QUOTA,
        aiRemaining: Math.max(0, env.DAILY_AI_QUOTA - aiRequestCount),
        burstLimit: env.SCAN_BURST_LIMIT,
        burstWindowSeconds: env.SCAN_BURST_WINDOW_SECONDS,
      };
    },
    { client }
  );
}
