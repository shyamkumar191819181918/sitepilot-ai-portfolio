import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  GitHubExecution,
  GitHubExecutionStatus,
  GitHubInstallation,
  GitHubInstallationStatus,
  GitHubRepository,
} from '@/types/domain';
import {
  assertActiveProfile,
  assertValidUuid,
  withVerifiedUserTransaction,
} from '@/lib/db/guards';
import { getWebhookDbPool } from '@/lib/db/pool';
import { validateBranchName, validateRepoFullName } from '@/lib/github/path-guard';
import { AppError, mapDatabaseError } from '@/lib/utils/errors';

export const EXECUTION_LEASE_DURATION_MS = 2 * 60 * 1000; // 2 minutes

export const ACTIVE_EXECUTION_STATUSES: readonly GitHubExecutionStatus[] = [
  'pending',
  'branch_created',
  'committed',
] as const;

export const LEGAL_EXECUTION_TRANSITIONS: Record<
  GitHubExecutionStatus,
  ReadonlySet<GitHubExecutionStatus>
> = {
  pending: new Set(['branch_created', 'failed', 'abandoned']),
  branch_created: new Set(['committed', 'pr_opened', 'failed', 'abandoned']),
  committed: new Set(['pr_opened', 'failed', 'abandoned']),
  pr_opened: new Set(),
  failed: new Set(),
  abandoned: new Set(),
};

interface InstallationRow {
  id: string;
  owner_uid: string;
  installation_id: string | number;
  account_id: string | number | null;
  account_login: string;
  account_type: 'User' | 'Organization';
  verified_github_user_id: string | number | null;
  app_id: string | number | null;
  status: GitHubInstallationStatus;
  permissions_json: Record<string, unknown>;
  metadata_json: Record<string, unknown>;
  connected_at: Date;
  suspended_at: Date | null;
  disconnected_at: Date | null;
  updated_at: Date;
}

interface RepoRow {
  id: string;
  owner_uid: string;
  installation_record_id: string;
  github_repo_id: string | number;
  full_name: string;
  default_branch: string;
  is_private: boolean;
  is_selected: boolean;
  site_id: string | null;
  metadata_json: Record<string, unknown>;
  removed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ExecutionRow {
  id: string;
  owner_uid: string;
  proposal_id: string;
  repository_id: string;
  approval_review_id: string;
  base_branch: string;
  base_commit_sha: string;
  feature_branch: string;
  diff_hash: string;
  commit_sha: string | null;
  pr_number: number | null;
  pr_url: string | null;
  execution_status: GitHubExecutionStatus;
  lease_token: string | null;
  lease_expires_at: Date | null;
  heartbeat_at: Date | null;
  safe_failure_message: string | null;
  created_at: Date;
  updated_at: Date;
}

interface OAuthStateRow {
  id: string;
  owner_uid: string;
  purpose: 'install_connect' | 'reconnect';
  expected_installation_id: string | number | null;
  expires_at: Date;
  consumed_at: Date | null;
}

function mapInstallationRow(row: InstallationRow): GitHubInstallation {
  return {
    id: row.id,
    ownerUid: row.owner_uid,
    installationId: Number(row.installation_id),
    accountId: row.account_id !== null ? Number(row.account_id) : null,
    accountLogin: row.account_login,
    accountType: row.account_type,
    verifiedGitHubUserId:
      row.verified_github_user_id !== null ? Number(row.verified_github_user_id) : null,
    appId: row.app_id !== null ? Number(row.app_id) : null,
    status: row.status,
    permissionsJson: row.permissions_json ?? {},
    metadataJson: row.metadata_json ?? {},
    connectedAt: row.connected_at.toISOString(),
    suspendedAt: row.suspended_at ? row.suspended_at.toISOString() : null,
    disconnectedAt: row.disconnected_at ? row.disconnected_at.toISOString() : null,
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapRepoRow(row: RepoRow): GitHubRepository {
  return {
    id: row.id,
    ownerUid: row.owner_uid,
    installationRecordId: row.installation_record_id,
    githubRepoId: Number(row.github_repo_id),
    fullName: row.full_name,
    defaultBranch: row.default_branch,
    isPrivate: row.is_private,
    isSelected: row.is_selected,
    siteId: row.site_id,
    metadataJson: row.metadata_json ?? {},
    removedAt: row.removed_at ? row.removed_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapExecutionRow(row: ExecutionRow): GitHubExecution {
  return {
    id: row.id,
    ownerUid: row.owner_uid,
    proposalId: row.proposal_id,
    repositoryId: row.repository_id,
    approvalReviewId: row.approval_review_id,
    baseBranch: row.base_branch,
    baseCommitSha: row.base_commit_sha,
    featureBranch: row.feature_branch,
    diffHash: row.diff_hash,
    commitSha: row.commit_sha,
    prNumber: row.pr_number,
    prUrl: row.pr_url,
    executionStatus: row.execution_status,
    leaseToken: row.lease_token,
    leaseExpiresAt: row.lease_expires_at ? row.lease_expires_at.toISOString() : null,
    heartbeatAt: row.heartbeat_at ? row.heartbeat_at.toISOString() : null,
    safeFailureMessage: row.safe_failure_message,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function hashOAuthState(rawState: string): string {
  return crypto.createHash('sha256').update(rawState).digest('hex');
}

export async function createGitHubOAuthState(
  uid: string,
  input: {
    purpose?: 'install_connect' | 'reconnect';
    expectedInstallationId?: number | null;
    ttlSeconds?: number;
  } = {},
  client?: PoolClient
): Promise<{ id: string; state: string; expiresAt: string }> {
  const purpose = input.purpose ?? 'install_connect';
  const expectedInstallationId = input.expectedInstallationId ?? null;
  const ttlSeconds = Math.max(60, Math.min(900, input.ttlSeconds ?? 600));
  const rawState = crypto.randomBytes(32).toString('base64url');
  const stateHash = hashOAuthState(rawState);

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });
      const res = await tx.query<{ id: string; expires_at: Date }>(
        `INSERT INTO github_oauth_states (
           owner_uid, state_hash, purpose, expected_installation_id, expires_at
         )
         VALUES ($1, $2, $3, $4, now() + ($5::int * interval '1 second'))
         RETURNING id, expires_at`,
        [verifiedUid, stateHash, purpose, expectedInstallationId, ttlSeconds]
      );
      const row = res.rows[0]!;
      return {
        id: row.id,
        state: rawState,
        expiresAt: row.expires_at.toISOString(),
      };
    },
    { client }
  );
}

/**
 * Atomically consumes a single-use, non-expired OAuth state bound to `uid`.
 * Prevents replay and cross-SitePilot-UID state substitution.
 */
export async function consumeGitHubOAuthStateAtomic(
  uid: string,
  rawState: string,
  client?: PoolClient
): Promise<{
  id: string;
  purpose: 'install_connect' | 'reconnect';
  expectedInstallationId: number | null;
}> {
  if (!rawState || rawState.length < 16 || rawState.length > 256) {
    throw new AppError(400, 'INVALID_OAUTH_STATE', 'GitHub OAuth state parameter is invalid.');
  }
  const stateHash = hashOAuthState(rawState);

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });
      const res = await tx.query<OAuthStateRow>(
        `UPDATE github_oauth_states
         SET consumed_at = now()
         WHERE state_hash = $1
           AND owner_uid = $2
           AND consumed_at IS NULL
           AND expires_at > now()
         RETURNING id, owner_uid, purpose, expected_installation_id, expires_at, consumed_at`,
        [stateHash, verifiedUid]
      );
      const row = res.rows[0];
      if (!row) {
        throw new AppError(
          400,
          'INVALID_OR_EXPIRED_OAUTH_STATE',
          'GitHub connection session expired, was already used, or belongs to a different account. Please start again.'
        );
      }
      return {
        id: row.id,
        purpose: row.purpose,
        expectedInstallationId:
          row.expected_installation_id !== null ? Number(row.expected_installation_id) : null,
      };
    },
    { client }
  );
}

export function assertInstallationStatusActive(status: GitHubInstallationStatus): void {
  if (status === 'suspended') {
    throw new AppError(
      409,
      'INSTALLATION_SUSPENDED',
      'This GitHub App installation is currently suspended on GitHub. Unsuspend and re-verify it before continuing.'
    );
  }
  if (status !== 'active') {
    throw new AppError(
      409,
      'INSTALLATION_DISCONNECTED',
      'This GitHub App installation is disconnected. Reconnect it via GitHub authorization before continuing.'
    );
  }
}

export async function upsertGitHubInstallation(
  uid: string,
  input: {
    installationId: number;
    accountId: number;
    accountLogin: string;
    accountType: 'User' | 'Organization';
    verifiedGitHubUserId: number;
    appId: number;
    permissionsJson?: Record<string, unknown>;
    metadataJson?: Record<string, unknown>;
  },
  client?: PoolClient
): Promise<GitHubInstallation> {
  if (
    !Number.isInteger(input.installationId) ||
    input.installationId <= 0 ||
    !Number.isInteger(input.accountId) ||
    input.accountId <= 0 ||
    !Number.isInteger(input.verifiedGitHubUserId) ||
    input.verifiedGitHubUserId <= 0 ||
    !Number.isInteger(input.appId) ||
    input.appId <= 0
  ) {
    throw new AppError(400, 'INVALID_GITHUB_IDENTITY', 'Verified GitHub installation identity fields are required.');
  }

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      // Never silently reactivate a suspended installation during an upsert.
      const existing = await tx.query<{ status: GitHubInstallationStatus; account_id: string | number | null }>(
        `SELECT status, account_id
         FROM github_installations
         WHERE owner_uid = $1 AND installation_id = $2
         FOR UPDATE`,
        [verifiedUid, input.installationId]
      );
      if (existing.rows[0]?.status === 'suspended') {
        throw new AppError(
          409,
          'INSTALLATION_SUSPENDED',
          'Cannot reactivate a suspended GitHub installation through upsert. Verify unsuspension on GitHub first.'
        );
      }
      if (
        existing.rows[0]?.account_id !== null &&
        existing.rows[0]?.account_id !== undefined &&
        Number(existing.rows[0].account_id) !== input.accountId
      ) {
        throw new AppError(
          409,
          'GITHUB_ACCOUNT_MISMATCH',
          'Installation account identity does not match the previously bound GitHub account ID.'
        );
      }

      try {
        const res = await tx.query<InstallationRow>(
          `INSERT INTO github_installations (
             owner_uid, installation_id, account_id, account_login, account_type,
             verified_github_user_id, app_id, status, permissions_json, metadata_json,
             suspended_at, disconnected_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8::jsonb, $9::jsonb, NULL, NULL)
           ON CONFLICT (owner_uid, installation_id) DO UPDATE
             SET account_id = EXCLUDED.account_id,
                 account_login = EXCLUDED.account_login,
                 account_type = EXCLUDED.account_type,
                 verified_github_user_id = EXCLUDED.verified_github_user_id,
                 app_id = EXCLUDED.app_id,
                 status = 'active',
                 permissions_json = EXCLUDED.permissions_json,
                 metadata_json = EXCLUDED.metadata_json,
                 suspended_at = NULL,
                 disconnected_at = NULL
             WHERE github_installations.status <> 'suspended'
           RETURNING *`,
          [
            verifiedUid,
            input.installationId,
            input.accountId,
            input.accountLogin.slice(0, 120),
            input.accountType,
            input.verifiedGitHubUserId,
            input.appId,
            JSON.stringify(input.permissionsJson ?? {}),
            JSON.stringify(input.metadataJson ?? {}),
          ]
        );
        if (!res.rows[0]) {
          throw new AppError(
            409,
            'INSTALLATION_SUSPENDED',
            'Cannot reactivate a suspended GitHub installation through upsert.'
          );
        }
        return mapInstallationRow(res.rows[0]);
      } catch (err) {
        const pgErr = err as { code?: string; constraint?: string };
        if (pgErr?.code === '23505' && pgErr.constraint === 'idx_github_install_global_reserved') {
          throw new AppError(
            409,
            'INSTALLATION_ALREADY_CLAIMED',
            'This GitHub installation is already reserved or connected to another SitePilot account.'
          );
        }
        throw err;
      }
    },
    { client }
  );
}

export async function listGitHubInstallations(
  uid: string,
  client?: PoolClient
): Promise<GitHubInstallation[]> {
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);
      const res = await tx.query<InstallationRow>(
        `SELECT * FROM github_installations
         WHERE owner_uid = $1
         ORDER BY updated_at DESC`,
        [verifiedUid]
      );
      return res.rows.map(mapInstallationRow);
    },
    { client }
  );
}

export async function disconnectGitHubInstallation(
  uid: string,
  installationRecordId: string,
  client?: PoolClient
): Promise<GitHubInstallation> {
  const validId = assertValidUuid(installationRecordId, 'installationRecordId');
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });
      const res = await tx.query<InstallationRow>(
        `UPDATE github_installations
         SET status = 'disconnected', disconnected_at = now(), suspended_at = NULL
         WHERE id = $1 AND owner_uid = $2
         RETURNING *`,
        [validId, verifiedUid]
      );
      if (!res.rows[0]) {
        throw new AppError(404, 'INSTALLATION_NOT_FOUND', 'GitHub installation not found.');
      }
      await tx.query(
        `UPDATE github_repositories
         SET is_selected = false, removed_at = COALESCE(removed_at, now())
         WHERE installation_record_id = $1 AND owner_uid = $2`,
        [validId, verifiedUid]
      );
      return mapInstallationRow(res.rows[0]);
    },
    { client }
  );
}

export async function upsertGitHubRepositories(
  uid: string,
  installationRecordId: string,
  repos: Array<{
    githubRepoId: number;
    fullName: string;
    defaultBranch: string;
    isPrivate: boolean;
    metadataJson?: Record<string, unknown>;
  }>,
  options: { reconcileRemoved?: boolean; client?: PoolClient } = {}
): Promise<GitHubRepository[]> {
  const validInstallId = assertValidUuid(installationRecordId, 'installationRecordId');
  const reconcileRemoved = options.reconcileRemoved ?? true;

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      // Finding A1: verify installation is owned and active before any repository upsert
      const installRes = await tx.query<InstallationRow>(
        `SELECT * FROM github_installations
         WHERE id = $1 AND owner_uid = $2
         FOR SHARE`,
        [validInstallId, verifiedUid]
      );
      const installation = installRes.rows[0];
      if (!installation) {
        throw new AppError(404, 'INSTALLATION_NOT_FOUND', 'GitHub installation not found.');
      }
      assertInstallationStatusActive(installation.status);

      const saved: GitHubRepository[] = [];
      const activeRepoIds: number[] = [];

      for (const repo of repos) {
        const safeFullName = validateRepoFullName(repo.fullName);
        const safeDefaultBranch = validateBranchName(repo.defaultBranch);
        activeRepoIds.push(repo.githubRepoId);

        const res = await tx.query<RepoRow>(
          `INSERT INTO github_repositories (
             owner_uid, installation_record_id, github_repo_id, full_name,
             default_branch, is_private, metadata_json, removed_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NULL)
           ON CONFLICT (owner_uid, github_repo_id) DO UPDATE
             SET installation_record_id = EXCLUDED.installation_record_id,
                 full_name = EXCLUDED.full_name,
                 default_branch = EXCLUDED.default_branch,
                 is_private = EXCLUDED.is_private,
                 metadata_json = EXCLUDED.metadata_json,
                 removed_at = NULL
           RETURNING *`,
          [
            verifiedUid,
            validInstallId,
            repo.githubRepoId,
            safeFullName,
            safeDefaultBranch,
            repo.isPrivate,
            JSON.stringify(repo.metadataJson ?? {}),
          ]
        );
        saved.push(mapRepoRow(res.rows[0]!));
      }

      if (reconcileRemoved) {
        if (activeRepoIds.length === 0) {
          await tx.query(
            `UPDATE github_repositories
             SET removed_at = COALESCE(removed_at, now()),
                 is_selected = false
             WHERE installation_record_id = $1
               AND owner_uid = $2
               AND removed_at IS NULL`,
            [validInstallId, verifiedUid]
          );
        } else {
          await tx.query(
            `UPDATE github_repositories
             SET removed_at = COALESCE(removed_at, now()),
                 is_selected = false
             WHERE installation_record_id = $1
               AND owner_uid = $2
               AND removed_at IS NULL
               AND NOT (github_repo_id = ANY($3::bigint[]))`,
            [validInstallId, verifiedUid, activeRepoIds]
          );
        }
      }

      return saved;
    },
    { client: options.client }
  );
}

export async function listGitHubRepositories(
  uid: string,
  options: { includeRemoved?: boolean; client?: PoolClient } = {}
): Promise<GitHubRepository[]> {
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);
      const res = await tx.query<RepoRow>(
        `SELECT r.* FROM github_repositories r
         INNER JOIN github_installations i
           ON i.id = r.installation_record_id AND i.owner_uid = r.owner_uid
         WHERE r.owner_uid = $1
           AND ($2::boolean OR r.removed_at IS NULL)
         ORDER BY r.is_selected DESC, r.full_name ASC`,
        [verifiedUid, options.includeRemoved ?? false]
      );
      return res.rows.map(mapRepoRow);
    },
    { client: options.client }
  );
}

export async function getGitHubRepositoryWithInstallation(
  uid: string,
  repositoryId: string,
  client?: PoolClient
): Promise<{ repository: GitHubRepository; installation: GitHubInstallation } | null> {
  const validRepoId = assertValidUuid(repositoryId, 'repositoryId');
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);
      const rRes = await tx.query<RepoRow>(
        `SELECT * FROM github_repositories WHERE id = $1 AND owner_uid = $2`,
        [validRepoId, verifiedUid]
      );
      if (!rRes.rows[0]) return null;
      const iRes = await tx.query<InstallationRow>(
        `SELECT * FROM github_installations WHERE id = $1 AND owner_uid = $2`,
        [rRes.rows[0].installation_record_id, verifiedUid]
      );
      if (!iRes.rows[0]) return null;
      return {
        repository: mapRepoRow(rRes.rows[0]),
        installation: mapInstallationRow(iRes.rows[0]),
      };
    },
    { client }
  );
}

export async function selectGitHubRepository(
  uid: string,
  input: { repositoryId: string; isSelected: boolean; siteId?: string | null },
  client?: PoolClient
): Promise<GitHubRepository> {
  const validRepoId = assertValidUuid(input.repositoryId, 'repositoryId');
  const validSiteId = input.siteId ? assertValidUuid(input.siteId, 'siteId') : null;

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      // Consistent global lock order: profiles -> github_installations -> github_repositories -> sites
      const lookupRes = await tx.query<{ installation_record_id: string }>(
        `SELECT installation_record_id
         FROM github_repositories
         WHERE id = $1 AND owner_uid = $2`,
        [validRepoId, verifiedUid]
      );
      const initialInstallId = lookupRes.rows[0]?.installation_record_id;
      if (!initialInstallId) {
        throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Connected repository not found.');
      }

      const iCheck = await tx.query<InstallationRow>(
        `SELECT * FROM github_installations
         WHERE id = $1 AND owner_uid = $2
         FOR SHARE`,
        [initialInstallId, verifiedUid]
      );
      if (!iCheck.rows[0]) {
        throw new AppError(404, 'INSTALLATION_NOT_FOUND', 'Parent GitHub installation not found.');
      }

      const rCheck = await tx.query<RepoRow>(
        `SELECT * FROM github_repositories
         WHERE id = $1 AND owner_uid = $2
         FOR UPDATE`,
        [validRepoId, verifiedUid]
      );
      const repoRow = rCheck.rows[0];
      if (!repoRow) {
        throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Connected repository not found.');
      }
      if (repoRow.installation_record_id !== initialInstallId) {
        throw new AppError(
          409,
          'CONCURRENCY_CONFLICT',
          'Repository installation changed concurrently. Please retry.'
        );
      }

      // Finding A10: disallow selecting removed repositories or inactive installations
      if (input.isSelected) {
        if (repoRow.removed_at !== null) {
          throw new AppError(
            409,
            'REPOSITORY_REMOVED',
            'This repository is no longer accessible through the GitHub installation.'
          );
        }
        assertInstallationStatusActive(iCheck.rows[0].status);
      }

      // Finding A10: disallow linking to archived or non-existent sites
      if (validSiteId !== null) {
        const sCheck = await tx.query<{ id: string; archived_at: Date | null }>(
          `SELECT id, archived_at FROM sites
           WHERE id = $1 AND owner_uid = $2
           FOR SHARE`,
          [validSiteId, verifiedUid]
        );
        if (!sCheck.rows[0]) {
          throw new AppError(404, 'SITE_NOT_FOUND', 'Target site not found.');
        }
        if (sCheck.rows[0].archived_at !== null) {
          throw new AppError(
            409,
            'SITE_ARCHIVED',
            'Cannot link a repository to an archived site.'
          );
        }
      }

      const res = await tx.query<RepoRow>(
        `UPDATE github_repositories
         SET is_selected = $3,
             site_id = CASE WHEN $4::boolean THEN $5::uuid ELSE site_id END
         WHERE id = $1 AND owner_uid = $2
         RETURNING *`,
        [
          validRepoId,
          verifiedUid,
          input.isSelected,
          input.siteId !== undefined,
          validSiteId,
        ]
      );
      return mapRepoRow(res.rows[0]!);
    },
    { client }
  );
}

/**
 * Verifies an active execution lease AND confirms the associated proposal is still
 * APPROVED at the expected version and content hash before a remote GitHub write phase.
 */
export async function assertActiveExecutionLease(
  uid: string,
  input: {
    executionId: string;
    leaseToken: string;
    proposalId: string;
    expectedVersion: number;
    expectedContentHash: string;
    extendLeaseMs?: number;
  },
  client?: PoolClient
): Promise<GitHubExecution> {
  const validExecId = assertValidUuid(input.executionId, 'executionId');
  const validLeaseToken = assertValidUuid(input.leaseToken, 'leaseToken');
  const validProposalId = assertValidUuid(input.proposalId, 'proposalId');
  const extendMs = Math.max(30_000, Math.min(300_000, input.extendLeaseMs ?? EXECUTION_LEASE_DURATION_MS));

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      const pRes = await tx.query<{
        status: string;
        version: number;
        content_hash: string;
      }>(
        `SELECT status, version, content_hash
         FROM fix_proposals
         WHERE id = $1 AND owner_uid = $2
         FOR SHARE`,
        [validProposalId, verifiedUid]
      );
      const proposal = pRes.rows[0];
      if (!proposal || proposal.status !== 'APPROVED') {
        throw new AppError(
          409,
          'APPROVAL_REVOKED',
          'Execution halted because the proposal is no longer in APPROVED state.'
        );
      }
      if (
        proposal.version !== input.expectedVersion ||
        proposal.content_hash !== input.expectedContentHash
      ) {
        throw new AppError(
          409,
          'PROPOSAL_CONTENT_CHANGED',
          'Execution halted because the proposal version or content hash changed.'
        );
      }

      const eRes = await tx.query<ExecutionRow>(
        `UPDATE github_executions
         SET heartbeat_at = now(),
             lease_expires_at = now() + ($4::int * interval '1 millisecond')
         WHERE id = $1
           AND owner_uid = $2
           AND lease_token = $3::uuid
           AND lease_expires_at > now()
           AND execution_status = ANY($5::text[])
         RETURNING *`,
        [
          validExecId,
          verifiedUid,
          validLeaseToken,
          extendMs,
          [...ACTIVE_EXECUTION_STATUSES],
        ]
      );
      if (!eRes.rows[0]) {
        throw new AppError(
          409,
          'EXECUTION_LEASE_LOST',
          'Execution lease expired or was claimed by another worker. Aborting remote writes.'
        );
      }
      return mapExecutionRow(eRes.rows[0]);
    },
    { client }
  );
}

/**
 * Fenced execution state update enforcing lease token ownership, non-expiry,
 * and legal state-machine transitions. Terminal records can never be rewritten.
 */
export async function updateGitHubExecutionFenced(
  uid: string,
  input: {
    executionId: string;
    leaseToken: string;
    expectedStatuses: readonly GitHubExecutionStatus[];
    nextStatus: GitHubExecutionStatus;
    commitSha?: string | null;
    prNumber?: number | null;
    prUrl?: string | null;
    safeFailureMessage?: string | null;
  },
  client?: PoolClient
): Promise<GitHubExecution> {
  const validId = assertValidUuid(input.executionId, 'executionId');
  const validLeaseToken = assertValidUuid(input.leaseToken, 'leaseToken');

  if (input.expectedStatuses.length === 0) {
    throw new AppError(400, 'INVALID_EXECUTION_TRANSITION', 'Expected previous status is required.');
  }
  for (const prev of input.expectedStatuses) {
    if (!LEGAL_EXECUTION_TRANSITIONS[prev]?.has(input.nextStatus)) {
      throw new AppError(
        409,
        'INVALID_EXECUTION_TRANSITION',
        `Illegal execution transition from ${prev} to ${input.nextStatus}.`
      );
    }
  }

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      const isTerminal =
        input.nextStatus === 'pr_opened' ||
        input.nextStatus === 'failed' ||
        input.nextStatus === 'abandoned';

      const res = await tx.query<ExecutionRow>(
        `UPDATE github_executions
         SET execution_status = $4,
             commit_sha = COALESCE($5, commit_sha),
             pr_number = COALESCE($6, pr_number),
             pr_url = COALESCE($7, pr_url),
             safe_failure_message = $8,
             heartbeat_at = now(),
             lease_expires_at = CASE WHEN $9::boolean THEN now() ELSE lease_expires_at END
         WHERE id = $1
           AND owner_uid = $2
           AND lease_token = $3::uuid
           AND lease_expires_at > now()
           AND execution_status = ANY($10::text[])
         RETURNING *`,
        [
          validId,
          verifiedUid,
          validLeaseToken,
          input.nextStatus,
          input.commitSha ?? null,
          input.prNumber ?? null,
          input.prUrl ?? null,
          input.safeFailureMessage ? input.safeFailureMessage.slice(0, 500) : null,
          isTerminal,
          [...input.expectedStatuses],
        ]
      );

      if (!res.rows[0]) {
        const current = await tx.query<{
          execution_status: GitHubExecutionStatus;
          lease_token: string | null;
          is_lease_live: boolean;
        }>(
          `SELECT execution_status,
                  lease_token,
                  (lease_expires_at IS NOT NULL AND lease_expires_at > now()) AS is_lease_live
           FROM github_executions
           WHERE id = $1 AND owner_uid = $2`,
          [validId, verifiedUid]
        );
        const row = current.rows[0];
        if (!row) {
          throw new AppError(404, 'EXECUTION_NOT_FOUND', 'Execution record not found.');
        }
        if (row.lease_token !== validLeaseToken) {
          throw new AppError(
            409,
            'EXECUTION_LEASE_MISMATCH',
            'Execution lease token does not match the active worker.'
          );
        }
        if (!row.is_lease_live) {
          throw new AppError(
            409,
            'EXECUTION_LEASE_EXPIRED',
            'Execution lease expired before this state update could commit.'
          );
        }
        throw new AppError(
          409,
          'INVALID_EXECUTION_TRANSITION',
          `Execution is currently ${row.execution_status} and cannot transition to ${input.nextStatus}.`
        );
      }
      return mapExecutionRow(res.rows[0]);
    },
    { client }
  );
}

/**
 * Transitions an expired non-terminal execution to `abandoned` so recovery
 * can inspect GitHub and safely acquire a fresh lease.
 */
export async function abandonExpiredExecution(
  uid: string,
  executionId: string,
  safeFailureMessage = 'Execution lease expired before completion; eligible for reconciled retry.',
  client?: PoolClient
): Promise<GitHubExecution | null> {
  const validId = assertValidUuid(executionId, 'executionId');
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      const res = await tx.query<ExecutionRow>(
        `UPDATE github_executions
         SET execution_status = 'abandoned',
             safe_failure_message = $3
         WHERE id = $1
           AND owner_uid = $2
           AND execution_status = ANY($4::text[])
           AND (lease_expires_at IS NULL OR lease_expires_at <= now())
         RETURNING *`,
        [
          validId,
          verifiedUid,
          safeFailureMessage.slice(0, 500),
          [...ACTIVE_EXECUTION_STATUSES],
        ]
      );
      return res.rows[0] ? mapExecutionRow(res.rows[0]) : null;
    },
    { client }
  );
}

export async function listGitHubExecutionsByProposal(
  uid: string,
  proposalId: string,
  client?: PoolClient
): Promise<GitHubExecution[]> {
  const validProposalId = assertValidUuid(proposalId, 'proposalId');
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);
      const res = await tx.query<ExecutionRow>(
        `SELECT * FROM github_executions
         WHERE proposal_id = $1 AND owner_uid = $2
         ORDER BY created_at DESC`,
        [validProposalId, verifiedUid]
      );
      return res.rows.map(mapExecutionRow);
    },
    { client }
  );
}

export async function getActiveOrLatestExecutionByApprovalReview(
  uid: string,
  approvalReviewId: string,
  client?: PoolClient
): Promise<GitHubExecution | null> {
  const validReviewId = assertValidUuid(approvalReviewId, 'approvalReviewId');
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);
      const res = await tx.query<ExecutionRow>(
        `SELECT * FROM github_executions
         WHERE approval_review_id = $1 AND owner_uid = $2
         ORDER BY
           CASE WHEN execution_status = 'pr_opened' THEN 0
                WHEN execution_status IN ('pending', 'branch_created', 'committed') THEN 1
                ELSE 2 END,
           created_at DESC
         LIMIT 1`,
        [validReviewId, verifiedUid]
      );
      return res.rows[0] ? mapExecutionRow(res.rows[0]) : null;
    },
    { client }
  );
}

// ---------------------------------------------------------------------------
// Dedicated least-privilege webhook role synchronization (Finding 1 & A3)
// ---------------------------------------------------------------------------

export async function withWebhookTransaction<T>(
  installationId: number | null,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const pool = await getWebhookDbPool();
  const client = await pool.connect();
  let began = false;

  try {
    await client.query('BEGIN');
    began = true;
    if (installationId !== null && Number.isInteger(installationId) && installationId > 0) {
      await client.query(`SELECT set_config('app.webhook_installation_id', $1, true)`, [
        String(installationId),
      ]);
    }
    const result = await fn(client);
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

export interface GitHubWebhookProcessInput {
  deliveryId: string;
  event: string;
  action: string | null;
  installationId: number | null;
  expectedAppId?: number | null;
  appId?: number | null;
  accountId?: number | null;
  suspendedAt?: string | null;
  repositoriesAdded?: Array<{
    id: number;
    full_name: string;
    default_branch?: string | null;
    private?: boolean;
  }>;
  repositoriesRemoved?: Array<{ id: number }>;
}

/**
 * Checks which GitHub repo IDs already exist under an installation using the
 * dedicated least-privilege `sitepilot_webhook` role (used to avoid guessing
 * `default_branch` when webhook payloads omit it).
 */
export async function getExistingWebhookRepoIds(
  installationId: number,
  githubRepoIds: readonly number[]
): Promise<Set<number>> {
  const cleanIds = githubRepoIds.filter((id) => Number.isInteger(id) && id > 0);
  if (cleanIds.length === 0) return new Set();

  return withWebhookTransaction(installationId, async (tx) => {
    const res = await tx.query<{ github_repo_id: string | number }>(
      `SELECT r.github_repo_id
       FROM github_repositories r
       INNER JOIN github_installations i ON i.id = r.installation_record_id
       WHERE i.installation_id = $1
         AND r.github_repo_id = ANY($2::bigint[])`,
      [installationId, cleanIds]
    );
    return new Set(res.rows.map((r) => Number(r.github_repo_id)));
  });
}

/**
 * Atomically deduplicates `x-github-delivery` and synchronizes installation /
 * repository state using the dedicated least-privilege `sitepilot_webhook` role.
 */
export async function processGitHubWebhookEvent(
  input: GitHubWebhookProcessInput
): Promise<{ duplicate: boolean; applied: boolean; outcome: string }> {
  const cleanDelivery = input.deliveryId.trim();
  if (!cleanDelivery || cleanDelivery.length > 128) {
    throw new AppError(400, 'INVALID_WEBHOOK_DELIVERY', 'Missing or invalid x-github-delivery header.');
  }

  // Enforce strict App ID and account ID validation before mutating any state.
  if (input.installationId !== null && input.installationId > 0) {
    if (
      !Number.isInteger(input.expectedAppId) ||
      !input.expectedAppId ||
      input.expectedAppId <= 0
    ) {
      throw new AppError(503, 'GITHUB_APP_NOT_CONFIGURED', 'Expected GitHub App ID is required.');
    }
    if (!Number.isInteger(input.appId) || !input.appId || input.appId <= 0) {
      throw new AppError(400, 'MISSING_INSTALLATION_IDENTITY', 'Webhook installation app_id is required.');
    }
    if (input.appId !== input.expectedAppId) {
      throw new AppError(403, 'GITHUB_APP_MISMATCH', 'Webhook installation app_id does not match this GitHub App.');
    }
    if (!Number.isInteger(input.accountId) || !input.accountId || input.accountId <= 0) {
      throw new AppError(400, 'MISSING_INSTALLATION_IDENTITY', 'Webhook installation account_id is required.');
    }
  }

  return withWebhookTransaction(input.installationId, async (tx) => {
    const dedupe = await tx.query<{ delivery_id: string }>(
      `INSERT INTO github_webhook_deliveries (delivery_id, event, action, installation_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (delivery_id) DO NOTHING
       RETURNING delivery_id`,
      [
        cleanDelivery,
        input.event.slice(0, 64),
        input.action ? input.action.slice(0, 64) : null,
        input.installationId,
      ]
    );
    if (dedupe.rows.length === 0) {
      return { duplicate: true, applied: false, outcome: 'duplicate_delivery_ignored' };
    }

    if (!input.installationId || input.installationId <= 0) {
      return { duplicate: false, applied: false, outcome: 'no_installation_id' };
    }

    const verifiedAppId = input.appId!;
    const verifiedAccountId = input.accountId!;

    if (input.event === 'installation') {
      if (input.action === 'created') {
        // Deliberately do NOT auto-bind an installation to any SitePilot user via webhook.
        // Binding requires verified GitHub App user-authorization OAuth callback.
        return { duplicate: false, applied: false, outcome: 'installation_created_awaiting_oauth' };
      }

      if (input.action === 'suspend') {
        const res = await tx.query<{ id: string }>(
          `UPDATE github_installations
           SET status = 'suspended',
               suspended_at = COALESCE($2::timestamptz, now())
           WHERE installation_id = $1
             AND status IN ('active', 'suspended')
             AND app_id = $3::bigint
             AND account_id = $4::bigint
           RETURNING id`,
          [input.installationId, input.suspendedAt ?? null, verifiedAppId, verifiedAccountId]
        );
        for (const row of res.rows) {
          await tx.query(
            `UPDATE github_repositories
             SET is_selected = false
             WHERE installation_record_id = $1`,
            [row.id]
          );
        }
        return {
          duplicate: false,
          applied: res.rows.length > 0,
          outcome: res.rows.length > 0 ? 'installation_suspended' : 'installation_not_bound_or_mismatch',
        };
      }

      if (input.action === 'unsuspend') {
        // Only unsuspend if current state is 'suspended', payload shows suspended_at cleared,
        // and verified app_id/account_id match the stored installation identity (NO wildcards or NULL bypass).
        if (input.suspendedAt) {
          return { duplicate: false, applied: false, outcome: 'unsuspend_payload_still_suspended' };
        }
        const res = await tx.query<{ id: string }>(
          `UPDATE github_installations
           SET status = 'active',
               suspended_at = NULL
           WHERE installation_id = $1
             AND status = 'suspended'
             AND app_id = $2::bigint
             AND account_id = $3::bigint
           RETURNING id`,
          [input.installationId, verifiedAppId, verifiedAccountId]
        );
        return {
          duplicate: false,
          applied: res.rows.length > 0,
          outcome: res.rows.length > 0 ? 'installation_unsuspended' : 'unsuspend_ignored_state_mismatch',
        };
      }

      if (input.action === 'deleted') {
        const res = await tx.query<{ id: string }>(
          `UPDATE github_installations
           SET status = 'disconnected',
               disconnected_at = now(),
               suspended_at = NULL
           WHERE installation_id = $1
             AND status IN ('active', 'suspended')
             AND app_id = $2::bigint
             AND account_id = $3::bigint
           RETURNING id`,
          [input.installationId, verifiedAppId, verifiedAccountId]
        );
        for (const row of res.rows) {
          await tx.query(
            `UPDATE github_repositories
             SET is_selected = false,
                 removed_at = COALESCE(removed_at, now())
             WHERE installation_record_id = $1`,
            [row.id]
          );
        }
        return {
          duplicate: false,
          applied: res.rows.length > 0,
          outcome: res.rows.length > 0 ? 'installation_deleted' : 'installation_not_bound_or_mismatch',
        };
      }
    }

    if (input.event === 'installation_repositories') {
      const installRes = await tx.query<{
        id: string;
        owner_uid: string;
        status: GitHubInstallationStatus;
      }>(
        `SELECT id, owner_uid, status
         FROM github_installations
         WHERE installation_id = $1
           AND status IN ('active', 'suspended')
           AND app_id = $2::bigint
           AND account_id = $3::bigint
         LIMIT 1`,
        [input.installationId, verifiedAppId, verifiedAccountId]
      );
      const install = installRes.rows[0];
      if (!install) {
        return { duplicate: false, applied: false, outcome: 'installation_not_bound_or_mismatch' };
      }

      if (input.action === 'added' && input.repositoriesAdded?.length) {
        if (install.status !== 'active') {
          return { duplicate: false, applied: false, outcome: 'repositories_added_ignored_inactive_installation' };
        }
        let count = 0;
        for (const repo of input.repositoriesAdded) {
          const safeFullName = validateRepoFullName(repo.full_name);
          const hasExplicitBranch =
            typeof repo.default_branch === 'string' && repo.default_branch.trim().length > 0;
          const safeDefaultBranch = hasExplicitBranch
            ? validateBranchName(repo.default_branch!.trim())
            : null;

          if (safeDefaultBranch !== null) {
            await tx.query(
              `INSERT INTO github_repositories (
                 owner_uid, installation_record_id, github_repo_id, full_name,
                 default_branch, is_private, metadata_json, removed_at
               )
               VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, NULL)
               ON CONFLICT (owner_uid, github_repo_id) DO UPDATE
                 SET installation_record_id = EXCLUDED.installation_record_id,
                     full_name = EXCLUDED.full_name,
                     default_branch = EXCLUDED.default_branch,
                     is_private = EXCLUDED.is_private,
                     removed_at = NULL`,
              [
                install.owner_uid,
                install.id,
                repo.id,
                safeFullName,
                safeDefaultBranch,
                Boolean(repo.private),
              ]
            );
          } else {
            // Preserve existing default_branch; NEVER guess 'main' for a new repository!
            const updated = await tx.query(
              `UPDATE github_repositories
               SET installation_record_id = $2,
                   full_name = $4,
                   is_private = $5,
                   removed_at = NULL
               WHERE owner_uid = $1
                 AND github_repo_id = $3
               RETURNING id`,
              [install.owner_uid, install.id, repo.id, safeFullName, Boolean(repo.private)]
            );
            if (updated.rows.length === 0) {
              throw new AppError(
                400,
                'MISSING_DEFAULT_BRANCH',
                `Repository "${safeFullName}" omitted default_branch and has no existing record to preserve.`
              );
            }
          }
          count += 1;
        }
        return { duplicate: false, applied: count > 0, outcome: `repositories_added_${count}` };
      }

      if (input.action === 'removed' && input.repositoriesRemoved?.length) {
        const ids = input.repositoriesRemoved
          .map((r) => r.id)
          .filter((id) => Number.isInteger(id) && id > 0);
        if (ids.length > 0) {
          await tx.query(
            `UPDATE github_repositories
             SET removed_at = COALESCE(removed_at, now()),
                 is_selected = false
             WHERE installation_record_id = $1
               AND github_repo_id = ANY($2::bigint[])`,
            [install.id, ids]
          );
        }
        return { duplicate: false, applied: ids.length > 0, outcome: `repositories_removed_${ids.length}` };
      }
    }

    return { duplicate: false, applied: false, outcome: 'event_ignored' };
  });
}
