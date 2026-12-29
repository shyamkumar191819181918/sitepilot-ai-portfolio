import type { PoolClient } from 'pg';
import type { Site } from '@/types/domain';
import {
  assertActiveProfile,
  assertValidUuid,
  withVerifiedUserTransaction,
} from '@/lib/db/guards';
import { normalizeCanonicalSiteUrl } from '@/lib/security/url-guard';
import { AppError } from '@/lib/utils/errors';

interface SiteRow {
  id: string;
  owner_uid: string;
  name: string;
  canonical_url: string;
  canonical_origin: string;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
}

export function mapSiteRow(row: SiteRow): Site {
  return {
    id: row.id,
    ownerUid: row.owner_uid,
    name: row.name,
    canonicalUrl: row.canonical_url,
    canonicalOrigin: row.canonical_origin,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
  };
}

export async function createSite(
  uid: string,
  input: { name: string; url: string },
  client?: PoolClient
): Promise<Site> {
  const { canonicalUrl, canonicalOrigin } = normalizeCanonicalSiteUrl(input.url);
  const name = input.name.trim();
  if (!name || name.length > 120) {
    throw new AppError(400, 'INVALID_SITE_NAME', 'Site name must be between 1 and 120 characters.');
  }

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      const existing = await tx.query<SiteRow>(
        `SELECT id, owner_uid, name, canonical_url, canonical_origin, created_at, updated_at, archived_at
         FROM sites
         WHERE owner_uid = $1 AND canonical_url = $2`,
        [verifiedUid, canonicalUrl]
      );

      if (existing.rows[0]) {
        if (existing.rows[0].archived_at !== null) {
          throw new AppError(
            409,
            'SITE_ARCHIVED',
            'This website URL was previously archived and remains reserved. Re-adding it is not allowed.'
          );
        }
        throw new AppError(
          409,
          'SITE_EXISTS',
          'A website with this canonical URL already exists in your account.'
        );
      }

      try {
        const res = await tx.query<SiteRow>(
          `INSERT INTO sites (owner_uid, name, canonical_url, canonical_origin)
           VALUES ($1, $2, $3, $4)
           RETURNING id, owner_uid, name, canonical_url, canonical_origin, created_at, updated_at, archived_at`,
          [verifiedUid, name, canonicalUrl, canonicalOrigin]
        );
        return mapSiteRow(res.rows[0]!);
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr.code === '23505') {
          const raceRow = await tx.query<{ archived_at: Date | null }>(
            `SELECT archived_at FROM sites WHERE owner_uid = $1 AND canonical_url = $2`,
            [verifiedUid, canonicalUrl]
          );
          if (raceRow.rows[0]?.archived_at) {
            throw new AppError(
              409,
              'SITE_ARCHIVED',
              'This website URL was previously archived and remains reserved.'
            );
          }
          throw new AppError(409, 'SITE_EXISTS', 'A website with this canonical URL already exists.');
        }
        throw err;
      }
    },
    { client }
  );
}

export async function listSites(
  uid: string,
  options: { includeArchived?: boolean; client?: PoolClient } = {}
): Promise<Site[]> {
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const whereArchived = options.includeArchived ? '' : 'AND archived_at IS NULL';
      const res = await tx.query<SiteRow>(
        `SELECT id, owner_uid, name, canonical_url, canonical_origin, created_at, updated_at, archived_at
         FROM sites
         WHERE owner_uid = $1 ${whereArchived}
         ORDER BY created_at DESC`,
        [verifiedUid]
      );
      return res.rows.map(mapSiteRow);
    },
    { client: options.client }
  );
}

export async function getSiteById(
  uid: string,
  siteId: string,
  options: { includeArchived?: boolean; client?: PoolClient } = {}
): Promise<Site | null> {
  const validSiteId = assertValidUuid(siteId, 'siteId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const whereArchived = options.includeArchived ? '' : 'AND archived_at IS NULL';
      const res = await tx.query<SiteRow>(
        `SELECT id, owner_uid, name, canonical_url, canonical_origin, created_at, updated_at, archived_at
         FROM sites
         WHERE id = $1 AND owner_uid = $2 ${whereArchived}`,
        [validSiteId, verifiedUid]
      );
      return res.rows[0] ? mapSiteRow(res.rows[0]) : null;
    },
    { client: options.client }
  );
}

export async function updateSite(
  uid: string,
  siteId: string,
  input: { name?: string; url?: string },
  client?: PoolClient
): Promise<Site> {
  const validSiteId = assertValidUuid(siteId, 'siteId');
  const normalizedUrl = input.url ? normalizeCanonicalSiteUrl(input.url) : null;
  const trimmedName = input.name?.trim();

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      const currentRes = await tx.query<SiteRow>(
        `SELECT id, owner_uid, name, canonical_url, canonical_origin, created_at, updated_at, archived_at
         FROM sites
         WHERE id = $1 AND owner_uid = $2
         FOR UPDATE`,
        [validSiteId, verifiedUid]
      );

      const current = currentRes.rows[0];
      if (!current) {
        throw new AppError(404, 'SITE_NOT_FOUND', 'Website not found.');
      }
      if (current.archived_at !== null) {
        throw new AppError(409, 'SITE_ARCHIVED', 'Archived websites cannot be modified.');
      }

      const nextName = trimmedName ?? current.name;
      const nextCanonicalUrl = normalizedUrl?.canonicalUrl ?? current.canonical_url;
      const nextCanonicalOrigin = normalizedUrl?.canonicalOrigin ?? current.canonical_origin;

      try {
        const res = await tx.query<SiteRow>(
          `UPDATE sites
           SET name = $3, canonical_url = $4, canonical_origin = $5
           WHERE id = $1 AND owner_uid = $2 AND archived_at IS NULL
           RETURNING id, owner_uid, name, canonical_url, canonical_origin, created_at, updated_at, archived_at`,
          [validSiteId, verifiedUid, nextName, nextCanonicalUrl, nextCanonicalOrigin]
        );
        return mapSiteRow(res.rows[0]!);
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr.code === '23505') {
          const conflictRes = await tx.query<{ archived_at: Date | null }>(
            `SELECT archived_at FROM sites WHERE owner_uid = $1 AND canonical_url = $2`,
            [verifiedUid, nextCanonicalUrl]
          );
          if (conflictRes.rows[0]?.archived_at) {
            throw new AppError(
              409,
              'SITE_ARCHIVED',
              'The target URL belongs to an archived website and remains reserved.'
            );
          }
          throw new AppError(409, 'SITE_EXISTS', 'Another website already uses this canonical URL.');
        }
        throw err;
      }
    },
    { client }
  );
}

/**
 * Soft-archives a site. Never deletes rows or historical scans/findings.
 */
export async function archiveSite(
  uid: string,
  siteId: string,
  client?: PoolClient
): Promise<Site> {
  const validSiteId = assertValidUuid(siteId, 'siteId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      const currentRes = await tx.query<SiteRow>(
        `SELECT id, owner_uid, name, canonical_url, canonical_origin, created_at, updated_at, archived_at
         FROM sites
         WHERE id = $1 AND owner_uid = $2
         FOR UPDATE`,
        [validSiteId, verifiedUid]
      );

      const current = currentRes.rows[0];
      if (!current) {
        throw new AppError(404, 'SITE_NOT_FOUND', 'Website not found.');
      }
      if (current.archived_at !== null) {
        return mapSiteRow(current);
      }

      const res = await tx.query<SiteRow>(
        `UPDATE sites
         SET archived_at = now()
         WHERE id = $1 AND owner_uid = $2 AND archived_at IS NULL
         RETURNING id, owner_uid, name, canonical_url, canonical_origin, created_at, updated_at, archived_at`,
        [validSiteId, verifiedUid]
      );
      return mapSiteRow(res.rows[0]!);
    },
    { client }
  );
}
