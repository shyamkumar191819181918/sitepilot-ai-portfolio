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
import { AppError } from '@/lib/utils/errors';

interface InstallationRow {
  id: string;
  owner_uid: string;
  installation_id: string | number;
  account_login: string;
  account_type: 'User' | 'Organization';
  status: GitHubInstallationStatus;
  permissions_json: Record<string, unknown>;
  metadata_json: Record<string, unknown>;
  connected_at: Date;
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
  safe_failure_message: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapInstallationRow(row: InstallationRow): GitHubInstallation {
  return {
    id: row.id,
    ownerUid: row.owner_uid,
    installationId: Number(row.installation_id),
    accountLogin: row.account_login,
    accountType: row.account_type,
    status: row.status,
    permissionsJson: row.permissions_json ?? {},
    metadataJson: row.metadata_json ?? {},
    connectedAt: row.connected_at.toISOString(),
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
    safeFailureMessage: row.safe_failure_message,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function upsertGitHubInstallation(
  uid: string,
  input: {
    installationId: number;
    accountLogin: string;
    accountType: 'User' | 'Organization';
    permissionsJson?: Record<string, unknown>;
    metadataJson?: Record<string, unknown>;
  },
  client?: PoolClient
): Promise<GitHubInstallation> {
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });
      const res = await tx.query<InstallationRow>(
        `INSERT INTO github_installations (
           owner_uid, installation_id, account_login, account_type,
           status, permissions_json, metadata_json, disconnected_at
         )
         VALUES ($1, $2, $3, $4, 'active', $5::jsonb, $6::jsonb, NULL)
         ON CONFLICT (owner_uid, installation_id) DO UPDATE
           SET account_login = EXCLUDED.account_login,
               account_type = EXCLUDED.account_type,
               status = 'active',
               permissions_json = EXCLUDED.permissions_json,
               metadata_json = EXCLUDED.metadata_json,
               disconnected_at = NULL
         RETURNING *`,
        [
          verifiedUid,
          input.installationId,
          input.accountLogin.slice(0, 120),
          input.accountType,
          JSON.stringify(input.permissionsJson ?? {}),
          JSON.stringify(input.metadataJson ?? {}),
        ]
      );
      return mapInstallationRow(res.rows[0]!);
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
         SET status = 'disconnected', disconnected_at = now()
         WHERE id = $1 AND owner_uid = $2
         RETURNING *`,
        [validId, verifiedUid]
      );
      if (!res.rows[0]) {
        throw new AppError(404, 'INSTALLATION_NOT_FOUND', 'GitHub installation not found.');
      }
      await tx.query(
        `UPDATE github_repositories
         SET is_selected = false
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
  client?: PoolClient
): Promise<GitHubRepository[]> {
  const validInstallId = assertValidUuid(installationRecordId, 'installationRecordId');
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });
      const saved: GitHubRepository[] = [];
      for (const repo of repos) {
        const res = await tx.query<RepoRow>(
          `INSERT INTO github_repositories (
             owner_uid, installation_record_id, github_repo_id, full_name,
             default_branch, is_private, metadata_json
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
           ON CONFLICT (owner_uid, github_repo_id) DO UPDATE
             SET installation_record_id = EXCLUDED.installation_record_id,
                 full_name = EXCLUDED.full_name,
                 default_branch = EXCLUDED.default_branch,
                 is_private = EXCLUDED.is_private,
                 metadata_json = EXCLUDED.metadata_json
           RETURNING *`,
          [
            verifiedUid,
            validInstallId,
            repo.githubRepoId,
            repo.fullName.slice(0, 255),
            repo.defaultBranch.slice(0, 255),
            repo.isPrivate,
            JSON.stringify(repo.metadataJson ?? {}),
          ]
        );
        saved.push(mapRepoRow(res.rows[0]!));
      }
      return saved;
    },
    { client }
  );
}

export async function listGitHubRepositories(
  uid: string,
  client?: PoolClient
): Promise<GitHubRepository[]> {
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);
      const res = await tx.query<RepoRow>(
        `SELECT * FROM github_repositories
         WHERE owner_uid = $1
         ORDER BY is_selected DESC, full_name ASC`,
        [verifiedUid]
      );
      return res.rows.map(mapRepoRow);
    },
    { client }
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
      if (!res.rows[0]) {
        throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Connected repository not found.');
      }
      return mapRepoRow(res.rows[0]);
    },
    { client }
  );
}

export async function createGitHubExecution(
  uid: string,
  input: {
    proposalId: string;
    repositoryId: string;
    approvalReviewId: string;
    baseBranch: string;
    baseCommitSha: string;
    featureBranch: string;
    diffHash: string;
  },
  client?: PoolClient
): Promise<GitHubExecution> {
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });
      const res = await tx.query<ExecutionRow>(
        `INSERT INTO github_executions (
           owner_uid, proposal_id, repository_id, approval_review_id,
           base_branch, base_commit_sha, feature_branch, diff_hash, execution_status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')
         RETURNING *`,
        [
          verifiedUid,
          assertValidUuid(input.proposalId, 'proposalId'),
          assertValidUuid(input.repositoryId, 'repositoryId'),
          assertValidUuid(input.approvalReviewId, 'approvalReviewId'),
          input.baseBranch,
          input.baseCommitSha,
          input.featureBranch,
          input.diffHash,
        ]
      );
      return mapExecutionRow(res.rows[0]!);
    },
    { client }
  );
}

export async function updateGitHubExecution(
  uid: string,
  executionId: string,
  input: {
    executionStatus: GitHubExecutionStatus;
    commitSha?: string | null;
    prNumber?: number | null;
    prUrl?: string | null;
    safeFailureMessage?: string | null;
  },
  client?: PoolClient
): Promise<GitHubExecution> {
  const validId = assertValidUuid(executionId, 'executionId');
  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      const res = await tx.query<ExecutionRow>(
        `UPDATE github_executions
         SET execution_status = $3,
             commit_sha = COALESCE($4, commit_sha),
             pr_number = COALESCE($5, pr_number),
             pr_url = COALESCE($6, pr_url),
             safe_failure_message = $7
         WHERE id = $1 AND owner_uid = $2
         RETURNING *`,
        [
          validId,
          verifiedUid,
          input.executionStatus,
          input.commitSha ?? null,
          input.prNumber ?? null,
          input.prUrl ?? null,
          input.safeFailureMessage ? input.safeFailureMessage.slice(0, 500) : null,
        ]
      );
      if (!res.rows[0]) {
        throw new AppError(404, 'EXECUTION_NOT_FOUND', 'Execution record not found.');
      }
      return mapExecutionRow(res.rows[0]);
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
