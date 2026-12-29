import type { PoolClient } from 'pg';
import type { Profile } from '@/types/domain';
import {
  assertActiveProfile,
  assertClientRlsIdentity,
  withVerifiedUserTransaction,
} from '@/lib/db/guards';
import { AppError } from '@/lib/utils/errors';

interface ProfileRow {
  uid: string;
  display_name: string;
  email: string | null;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
}

function mapProfileRow(row: ProfileRow): Profile {
  return {
    uid: row.uid,
    displayName: row.display_name,
    email: row.email,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
  };
}

/**
 * Idempotently bootstraps a user profile on sign-in.
 * Preserves existing custom display_name and NEVER silently unarchives an archived profile.
 */
export async function bootstrapProfile(
  uid: string,
  input: { displayName?: string; email?: string | null },
  client?: PoolClient
): Promise<Profile> {
  const defaultName = (input.displayName?.trim() || 'SitePilot User').slice(0, 120);
  const email = input.email?.trim() ? input.email.trim().slice(0, 320) : null;

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertClientRlsIdentity(tx, verifiedUid);

      const inserted = await tx.query<ProfileRow>(
        `INSERT INTO profiles (uid, display_name, email)
         VALUES ($1, $2, $3)
         ON CONFLICT (uid) DO UPDATE
           SET email = COALESCE(EXCLUDED.email, profiles.email)
           WHERE profiles.archived_at IS NULL
         RETURNING uid, display_name, email, created_at, updated_at, archived_at`,
        [verifiedUid, defaultName, email]
      );

      if (inserted.rows[0]) {
        return mapProfileRow(inserted.rows[0]);
      }

      // If no row returned from upsert, profile exists and is archived
      const existing = await tx.query<ProfileRow>(
        `SELECT uid, display_name, email, created_at, updated_at, archived_at
         FROM profiles WHERE uid = $1`,
        [verifiedUid]
      );
      if (!existing.rows[0]) {
        throw new AppError(409, 'PROFILE_NOT_INITIALIZED', 'Unable to initialize profile.');
      }
      if (existing.rows[0].archived_at !== null) {
        throw new AppError(403, 'PROFILE_ARCHIVED', 'This account has been archived.');
      }
      return mapProfileRow(existing.rows[0]);
    },
    { client }
  );
}

export async function getProfile(
  uid: string,
  options: { includeArchived?: boolean; client?: PoolClient } = {}
): Promise<Profile | null> {
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertClientRlsIdentity(tx, verifiedUid);
      const res = await tx.query<ProfileRow>(
        `SELECT uid, display_name, email, created_at, updated_at, archived_at
         FROM profiles WHERE uid = $1`,
        [verifiedUid]
      );
      const row = res.rows[0];
      if (!row) return null;
      if (row.archived_at !== null && !options.includeArchived) {
        throw new AppError(403, 'PROFILE_ARCHIVED', 'This account has been archived.');
      }
      return mapProfileRow(row);
    },
    { client: options.client }
  );
}

export async function updateProfileDisplayName(
  uid: string,
  displayName: string,
  client?: PoolClient
): Promise<Profile> {
  const cleaned = displayName.trim();
  if (!cleaned || cleaned.length > 120) {
    throw new AppError(400, 'INVALID_DISPLAY_NAME', 'Display name must be between 1 and 120 characters.');
  }

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });
      const res = await tx.query<ProfileRow>(
        `UPDATE profiles
         SET display_name = $2
         WHERE uid = $1 AND archived_at IS NULL
         RETURNING uid, display_name, email, created_at, updated_at, archived_at`,
        [verifiedUid, cleaned]
      );
      if (!res.rows[0]) {
        throw new AppError(403, 'PROFILE_ARCHIVED', 'Cannot update an archived profile.');
      }
      return mapProfileRow(res.rows[0]);
    },
    { client }
  );
}

export async function archiveProfile(
  uid: string,
  client?: PoolClient
): Promise<Profile> {
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertClientRlsIdentity(tx, verifiedUid);
      const existing = await tx.query<ProfileRow>(
        `SELECT uid, display_name, email, created_at, updated_at, archived_at
         FROM profiles WHERE uid = $1 FOR UPDATE`,
        [verifiedUid]
      );
      if (!existing.rows[0]) {
        throw new AppError(409, 'PROFILE_NOT_INITIALIZED', 'User profile has not been initialized.');
      }
      if (existing.rows[0].archived_at !== null) {
        return mapProfileRow(existing.rows[0]);
      }
      const res = await tx.query<ProfileRow>(
        `UPDATE profiles
         SET archived_at = now()
         WHERE uid = $1 AND archived_at IS NULL
         RETURNING uid, display_name, email, created_at, updated_at, archived_at`,
        [verifiedUid]
      );
      return mapProfileRow(res.rows[0]!);
    },
    { client }
  );
}
