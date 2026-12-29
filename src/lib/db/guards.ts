import type { PoolClient } from 'pg';
import { getDbPool } from './pool';
import { firebaseUidSchema, uuidSchema } from '@/lib/validation/schemas';
import { AppError, mapDatabaseError } from '@/lib/utils/errors';

export function assertValidUid(uid: string): string {
  const parsed = firebaseUidSchema.safeParse(uid);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_UID', 'Authenticated user identifier is invalid.');
  }
  return parsed.data;
}

export function assertValidUuid(id: string, label = 'id'): string {
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_UUID', `Invalid UUID format for ${label}.`);
  }
  return parsed.data;
}

/**
 * Sets transaction-local RLS identity on the given PoolClient.
 * Must only be invoked inside an active BEGIN...COMMIT transaction.
 */
export async function setTransactionRlsUid(client: PoolClient, uid: string): Promise<string> {
  const validUid = assertValidUid(uid);
  await client.query(`SELECT set_config('app.current_user_uid', $1, true)`, [validUid]);
  return validUid;
}

/**
 * Verifies that the supplied PoolClient currently holds the expected
 * transaction-local RLS identity on the SAME connection that executes the query.
 * Never treats arbitrary PoolClient possession as authorization.
 */
export async function assertClientRlsIdentity(
  client: PoolClient,
  expectedUid: string
): Promise<string> {
  const validUid = assertValidUid(expectedUid);
  const res = await client.query<{ current_uid: string | null }>(
    `SELECT NULLIF(current_setting('app.current_user_uid', true), '') AS current_uid`
  );
  const actualUid = res.rows[0]?.current_uid ?? null;
  if (actualUid !== validUid) {
    throw new AppError(
      403,
      'RLS_IDENTITY_MISMATCH',
      'Database transaction identity verification failed.'
    );
  }
  return validUid;
}

/**
 * Locks and verifies that the user's profile exists and is NOT archived.
 * Throws 409 PROFILE_NOT_INITIALIZED if missing, or 403 PROFILE_ARCHIVED if archived.
 */
export async function assertActiveProfile(
  client: PoolClient,
  uid: string,
  options: { forShare?: boolean } = {}
): Promise<{ uid: string; displayName: string }> {
  const validUid = await assertClientRlsIdentity(client, uid);
  const lockClause = options.forShare ? 'FOR SHARE' : '';
  const res = await client.query<{
    uid: string;
    display_name: string;
    archived_at: Date | null;
  }>(
    `SELECT uid, display_name, archived_at FROM profiles WHERE uid = $1 ${lockClause}`,
    [validUid]
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      409,
      'PROFILE_NOT_INITIALIZED',
      'User profile has not been initialized yet.'
    );
  }
  if (row.archived_at !== null) {
    throw new AppError(
      403,
      'PROFILE_ARCHIVED',
      'This account has been archived and cannot perform this action.'
    );
  }

  return { uid: row.uid, displayName: row.display_name };
}

/**
 * Runs a callback inside a single PostgreSQL transaction with verified
 * transaction-local RLS identity set to the authenticated Firebase UID.
 */
export async function withVerifiedUserTransaction<T>(
  uid: string,
  fn: (client: PoolClient, verifiedUid: string) => Promise<T>,
  options?: { client?: PoolClient }
): Promise<T> {
  const validUid = assertValidUid(uid);

  if (options?.client) {
    await assertClientRlsIdentity(options.client, validUid);
    return fn(options.client, validUid);
  }

  const pool = await getDbPool();
  const client = await pool.connect();
  let began = false;

  try {
    await client.query('BEGIN');
    began = true;
    await setTransactionRlsUid(client, validUid);
    const result = await fn(client, validUid);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    if (began) {
      await client.query('ROLLBACK').catch(() => undefined);
    }
    throw mapDatabaseError(err);
  } finally {
    client.release();
  }
}
