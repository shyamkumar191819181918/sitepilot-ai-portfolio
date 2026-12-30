import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  FixProposal,
  FixProposalReview,
  GitHubExecution,
  GitHubInstallation,
  GitHubRepository,
  ProposalStatus,
  ReviewDecision,
} from '@/types/domain';
import {
  assertActiveProfile,
  assertValidUuid,
  withVerifiedUserTransaction,
} from '@/lib/db/guards';
import {
  normalizeFullCommitSha,
  validateTargetFileList,
} from '@/lib/github/path-guard';
import {
  ACTIVE_EXECUTION_STATUSES,
  EXECUTION_LEASE_DURATION_MS,
  assertInstallationStatusActive,
} from '@/lib/db/repositories/github';
import { scanTextForSecrets } from '@/lib/security/secret-scan';
import { AppError } from '@/lib/utils/errors';

interface FixProposalRow {
  id: string;
  owner_uid: string;
  finding_id: string;
  recommendation_id: string | null;
  repository_id: string | null;
  base_commit_sha: string | null;
  title: string;
  problem: string;
  proposed_change: string;
  expected_benefit: string;
  relevant_context: string | null;
  risks: string;
  validation_plan: string;
  target_files: string[];
  unified_diff: string | null;
  content_hash: string;
  version: number;
  status: ProposalStatus;
  created_at: Date;
  updated_at: Date;
}

interface ReviewRow {
  id: string;
  proposal_id: string;
  owner_uid: string;
  decision: ReviewDecision;
  comments: string | null;
  approved_version: number;
  approved_content_hash: string;
  decided_at: Date;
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
  execution_status: GitHubExecution['executionStatus'];
  lease_token: string | null;
  lease_expires_at: Date | null;
  heartbeat_at: Date | null;
  safe_failure_message: string | null;
  created_at: Date;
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

interface InstallationRow {
  id: string;
  owner_uid: string;
  installation_id: string | number;
  account_id: string | number | null;
  account_login: string;
  account_type: 'User' | 'Organization';
  verified_github_user_id: string | number | null;
  app_id: string | number | null;
  status: GitHubInstallation['status'];
  permissions_json: Record<string, unknown>;
  metadata_json: Record<string, unknown>;
  connected_at: Date;
  suspended_at: Date | null;
  disconnected_at: Date | null;
  updated_at: Date;
}

const MAX_LENGTHS = {
  title: 240,
  problem: 4000,
  proposedChange: 12000,
  expectedBenefit: 2000,
  relevantContext: 16000,
  risks: 2000,
  validationPlan: 2000,
  unifiedDiff: 100000,
  comments: 2000,
} as const;

function assertMaxLength(value: string, max: number, label: string): string {
  if (value.length > max) {
    throw new AppError(
      400,
      'PROPOSAL_FIELD_TOO_LONG',
      `${label} exceeds the maximum allowed length of ${max} characters.`
    );
  }
  return value;
}

/**
 * Deterministic SHA-256 content hash covering EVERY reviewer-visible field of a fix proposal
 * plus its repository binding and normalized full base commit SHA.
 */
export function computeProposalContentHash(input: {
  title: string;
  problem: string;
  proposedChange: string;
  expectedBenefit: string;
  relevantContext: string | null;
  risks: string;
  validationPlan: string;
  targetFiles: string[];
  unifiedDiff: string | null;
  repositoryId: string | null;
  baseCommitSha: string | null;
}): string {
  const canonical = JSON.stringify({
    title: input.title,
    problem: input.problem,
    proposedChange: input.proposedChange,
    expectedBenefit: input.expectedBenefit,
    relevantContext: input.relevantContext ?? '',
    risks: input.risks,
    validationPlan: input.validationPlan,
    targetFiles: [...input.targetFiles].sort(),
    unifiedDiff: input.unifiedDiff ?? '',
    repositoryId: input.repositoryId ?? '',
    baseCommitSha: input.baseCommitSha ? input.baseCommitSha.toLowerCase() : '',
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function buildDeterministicFeatureBranchName(
  proposalId: string,
  approvalReviewId: string
): string {
  const p8 = proposalId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase();
  const r8 = approvalReviewId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase();
  return `sitepilot/fix-${p8}-${r8}`;
}

function mapProposalRow(row: FixProposalRow): FixProposal {
  return {
    id: row.id,
    ownerUid: row.owner_uid,
    findingId: row.finding_id,
    recommendationId: row.recommendation_id,
    repositoryId: row.repository_id,
    baseCommitSha: row.base_commit_sha,
    title: row.title,
    problem: row.problem,
    proposedChange: row.proposed_change,
    expectedBenefit: row.expected_benefit,
    relevantContext: row.relevant_context,
    risks: row.risks,
    validationPlan: row.validation_plan,
    targetFiles: Array.isArray(row.target_files) ? row.target_files : [],
    unifiedDiff: row.unified_diff,
    contentHash: row.content_hash,
    version: row.version,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapReviewRow(row: ReviewRow): FixProposalReview {
  return {
    id: row.id,
    proposalId: row.proposal_id,
    ownerUid: row.owner_uid,
    decision: row.decision,
    comments: row.comments,
    approvedVersion: row.approved_version,
    approvedContentHash: row.approved_content_hash,
    decidedAt: row.decided_at.toISOString(),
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

const LEGAL_TRANSITIONS: Record<ProposalStatus, ReadonlySet<ProposalStatus>> = {
  DRAFT: new Set(['PENDING_APPROVAL']),
  PENDING_APPROVAL: new Set(['APPROVED', 'REJECTED']),
  APPROVED: new Set(['REJECTED']),
  REJECTED: new Set(['PENDING_APPROVAL']),
};

export async function createFixProposal(
  uid: string,
  input: {
    findingId: string;
    recommendationId?: string | null;
    repositoryId?: string | null;
    baseCommitSha?: string | null;
    title: string;
    problem: string;
    proposedChange: string;
    expectedBenefit: string;
    relevantContext?: string | null;
    risks: string;
    validationPlan: string;
    targetFiles?: string[];
    unifiedDiff?: string | null;
    initialStatus?: 'DRAFT' | 'PENDING_APPROVAL';
  },
  client?: PoolClient
): Promise<FixProposal> {
  const validFindingId = assertValidUuid(input.findingId, 'findingId');
  const validRecId = input.recommendationId
    ? assertValidUuid(input.recommendationId, 'recommendationId')
    : null;
  const validRepoId = input.repositoryId
    ? assertValidUuid(input.repositoryId, 'repositoryId')
    : null;

  // Normalize & validate BEFORE hashing — never silently truncate after hashing (A5)
  const title = assertMaxLength(input.title.trim(), MAX_LENGTHS.title, 'title');
  const problem = assertMaxLength(input.problem.trim(), MAX_LENGTHS.problem, 'problem');
  const proposedChange = assertMaxLength(
    input.proposedChange.trim(),
    MAX_LENGTHS.proposedChange,
    'proposedChange'
  );
  const expectedBenefit = assertMaxLength(
    input.expectedBenefit.trim(),
    MAX_LENGTHS.expectedBenefit,
    'expectedBenefit'
  );
  const relevantContext =
    input.relevantContext !== undefined && input.relevantContext !== null && input.relevantContext.length > 0
      ? assertMaxLength(input.relevantContext, MAX_LENGTHS.relevantContext, 'relevantContext')
      : null;
  const risks = assertMaxLength(input.risks.trim(), MAX_LENGTHS.risks, 'risks');
  const validationPlan = assertMaxLength(
    input.validationPlan.trim(),
    MAX_LENGTHS.validationPlan,
    'validationPlan'
  );

  const unifiedDiff =
    input.unifiedDiff && input.unifiedDiff.trim().length > 0
      ? assertMaxLength(input.unifiedDiff, MAX_LENGTHS.unifiedDiff, 'unifiedDiff')
      : null;

  const targetFiles = validateTargetFileList(input.targetFiles ?? [], {
    requireNonEmpty: unifiedDiff !== null,
    maxFiles: 20,
  });

  let normalizedBaseSha: string | null = null;
  if (unifiedDiff !== null) {
    if (!validRepoId) {
      throw new AppError(
        400,
        'REPOSITORY_REQUIRED',
        'A repository binding is required when creating a proposal with a unified diff.'
      );
    }
    normalizedBaseSha = normalizeFullCommitSha(input.baseCommitSha);

    const diffSecrets = scanTextForSecrets(unifiedDiff);
    if (diffSecrets.length > 0) {
      throw new AppError(
        422,
        'SECRET_DETECTED_IN_PATCH',
        `Proposal blocked: ${diffSecrets.length} potential secret pattern(s) detected in the unified diff.`
      );
    }
  } else if (input.baseCommitSha) {
    normalizedBaseSha = normalizeFullCommitSha(input.baseCommitSha);
  }

  const status = input.initialStatus ?? 'PENDING_APPROVAL';

  const contentHash = computeProposalContentHash({
    title,
    problem,
    proposedChange,
    expectedBenefit,
    relevantContext,
    risks,
    validationPlan,
    targetFiles,
    unifiedDiff,
    repositoryId: validRepoId,
    baseCommitSha: normalizedBaseSha,
  });

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      const fCheck = await tx.query<{ id: string }>(
        `SELECT id FROM findings WHERE id = $1 AND owner_uid = $2`,
        [validFindingId, verifiedUid]
      );
      if (!fCheck.rows[0]) {
        throw new AppError(404, 'FINDING_NOT_FOUND', 'Finding not found.');
      }

      const res = await tx.query<FixProposalRow>(
        `INSERT INTO fix_proposals (
           owner_uid, finding_id, recommendation_id, repository_id, base_commit_sha,
           title, problem, proposed_change, expected_benefit, relevant_context,
           risks, validation_plan, target_files, unified_diff, content_hash, version, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15, 1, $16)
         RETURNING *`,
        [
          verifiedUid,
          validFindingId,
          validRecId,
          validRepoId,
          normalizedBaseSha,
          title,
          problem,
          proposedChange,
          expectedBenefit,
          relevantContext,
          risks,
          validationPlan,
          JSON.stringify(targetFiles),
          unifiedDiff,
          contentHash,
          status,
        ]
      );
      const proposal = mapProposalRow(res.rows[0]!);

      if (status === 'PENDING_APPROVAL') {
        await tx.query(
          `INSERT INTO fix_proposal_reviews (
             proposal_id, owner_uid, decision, comments, approved_version, approved_content_hash
           )
           VALUES ($1, $2, 'SUBMITTED', 'Submitted for human approval.', 1, $3)`,
          [proposal.id, verifiedUid, contentHash]
        );
      }

      return proposal;
    },
    { client }
  );
}

export async function listFixProposals(
  uid: string,
  options: { findingId?: string; status?: ProposalStatus; client?: PoolClient } = {}
): Promise<FixProposal[]> {
  const validFindingId = options.findingId
    ? assertValidUuid(options.findingId, 'findingId')
    : null;

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const conditions = ['owner_uid = $1'];
      const params: unknown[] = [verifiedUid];

      if (validFindingId) {
        params.push(validFindingId);
        conditions.push(`finding_id = $${params.length}`);
      }
      if (options.status) {
        params.push(options.status);
        conditions.push(`status = $${params.length}`);
      }

      const res = await tx.query<FixProposalRow>(
        `SELECT * FROM fix_proposals
         WHERE ${conditions.join(' AND ')}
         ORDER BY updated_at DESC`,
        params
      );
      return res.rows.map(mapProposalRow);
    },
    { client: options.client }
  );
}

export async function getFixProposalWithHistory(
  uid: string,
  proposalId: string,
  client?: PoolClient
): Promise<{ proposal: FixProposal; reviews: FixProposalReview[] } | null> {
  const validProposalId = assertValidUuid(proposalId, 'proposalId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const pRes = await tx.query<FixProposalRow>(
        `SELECT * FROM fix_proposals WHERE id = $1 AND owner_uid = $2`,
        [validProposalId, verifiedUid]
      );
      if (!pRes.rows[0]) return null;

      const rRes = await tx.query<ReviewRow>(
        `SELECT * FROM fix_proposal_reviews
         WHERE proposal_id = $1 AND owner_uid = $2
         ORDER BY decided_at DESC`,
        [validProposalId, verifiedUid]
      );

      return {
        proposal: mapProposalRow(pRes.rows[0]),
        reviews: rRes.rows.map(mapReviewRow),
      };
    },
    { client }
  );
}

async function transitionProposal(
  uid: string,
  proposalId: string,
  targetStatus: ProposalStatus,
  decision: ReviewDecision,
  options: { comments?: string; expectedContentHash?: string; client?: PoolClient } = {}
): Promise<{ proposal: FixProposal; review: FixProposalReview }> {
  const validProposalId = assertValidUuid(proposalId, 'proposalId');
  const comments = options.comments
    ? assertMaxLength(options.comments, MAX_LENGTHS.comments, 'comments')
    : null;

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      // Row-level exclusive lock prevents concurrent double-approval / stale-state / lease races
      const lockRes = await tx.query<FixProposalRow>(
        `SELECT * FROM fix_proposals WHERE id = $1 AND owner_uid = $2 FOR UPDATE`,
        [validProposalId, verifiedUid]
      );
      const current = lockRes.rows[0];
      if (!current) {
        throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Fix proposal not found.');
      }

      if (
        options.expectedContentHash &&
        options.expectedContentHash !== current.content_hash
      ) {
        throw new AppError(
          409,
          'PROPOSAL_CONTENT_CHANGED',
          'Proposal content has changed since you opened it. Please review the latest version before deciding.'
        );
      }

      const allowed = LEGAL_TRANSITIONS[current.status];
      if (!allowed?.has(targetStatus)) {
        throw new AppError(
          409,
          'INVALID_PROPOSAL_TRANSITION',
          `Cannot transition proposal from ${current.status} to ${targetStatus}.`
        );
      }

      // Finding 4: block reject/reopen while an active execution lease is running
      if (decision === 'REJECTED' || decision === 'REOPENED') {
        const activeLease = await tx.query<{ id: string }>(
          `SELECT id FROM github_executions
           WHERE proposal_id = $1
             AND owner_uid = $2
             AND execution_status = ANY($3::text[])
             AND lease_expires_at > now()
           LIMIT 1`,
          [validProposalId, verifiedUid, [...ACTIVE_EXECUTION_STATUSES]]
        );
        if (activeLease.rows[0]) {
          throw new AppError(
            409,
            'EXECUTION_IN_PROGRESS',
            'Cannot reject or reopen this proposal while a GitHub execution lease is actively running. Wait for it to finish or expire.'
          );
        }
      }

      const nextVersion =
        decision === 'REOPENED' ? current.version + 1 : current.version;

      const updated = await tx.query<FixProposalRow>(
        `UPDATE fix_proposals
         SET status = $3, version = $4
         WHERE id = $1 AND owner_uid = $2
         RETURNING *`,
        [validProposalId, verifiedUid, targetStatus, nextVersion]
      );

      const reviewRes = await tx.query<ReviewRow>(
        `INSERT INTO fix_proposal_reviews (
           proposal_id, owner_uid, decision, comments, approved_version, approved_content_hash
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          validProposalId,
          verifiedUid,
          decision,
          comments,
          nextVersion,
          current.content_hash,
        ]
      );

      return {
        proposal: mapProposalRow(updated.rows[0]!),
        review: mapReviewRow(reviewRes.rows[0]!),
      };
    },
    { client: options.client }
  );
}

export function submitProposalForApproval(
  uid: string,
  proposalId: string,
  options?: { comments?: string; client?: PoolClient }
) {
  return transitionProposal(uid, proposalId, 'PENDING_APPROVAL', 'SUBMITTED', options);
}

export function approveProposal(
  uid: string,
  proposalId: string,
  options?: { comments?: string; expectedContentHash?: string; client?: PoolClient }
) {
  return transitionProposal(uid, proposalId, 'APPROVED', 'APPROVED', options);
}

export function rejectProposal(
  uid: string,
  proposalId: string,
  options?: { comments?: string; expectedContentHash?: string; client?: PoolClient }
) {
  return transitionProposal(uid, proposalId, 'REJECTED', 'REJECTED', options);
}

export function reopenProposal(
  uid: string,
  proposalId: string,
  options?: { comments?: string; client?: PoolClient }
) {
  return transitionProposal(uid, proposalId, 'PENDING_APPROVAL', 'REOPENED', options);
}

function verifyProposalRowIntegrity(row: FixProposalRow): {
  proposal: FixProposal;
  normalizedBaseSha: string;
  targetFiles: string[];
} {
  if (row.status !== 'APPROVED') {
    throw new AppError(
      403,
      'APPROVAL_REQUIRED',
      'Explicit human approval is required before executing any GitHub write.'
    );
  }
  if (!row.unified_diff || !row.unified_diff.trim()) {
    throw new AppError(
      400,
      'MISSING_UNIFIED_DIFF',
      'This approved proposal does not contain a unified diff to apply.'
    );
  }
  if (!row.repository_id) {
    throw new AppError(
      409,
      'REPOSITORY_BINDING_REQUIRED',
      'This proposal was not bound to a repository at approval time. Regenerate and re-approve it against a target repository.'
    );
  }
  const normalizedBaseSha = normalizeFullCommitSha(row.base_commit_sha);
  const targetFiles = validateTargetFileList(
    Array.isArray(row.target_files) ? row.target_files : [],
    { requireNonEmpty: true, maxFiles: 20 }
  );

  const recomputedHash = computeProposalContentHash({
    title: row.title,
    problem: row.problem,
    proposedChange: row.proposed_change,
    expectedBenefit: row.expected_benefit,
    relevantContext: row.relevant_context,
    risks: row.risks,
    validationPlan: row.validation_plan,
    targetFiles,
    unifiedDiff: row.unified_diff,
    repositoryId: row.repository_id,
    baseCommitSha: normalizedBaseSha,
  });

  if (recomputedHash !== row.content_hash) {
    throw new AppError(
      409,
      'PROPOSAL_HASH_MISMATCH',
      'Stored proposal content no longer matches its recorded approval content hash. Execution halted.'
    );
  }

  return {
    proposal: mapProposalRow(row),
    normalizedBaseSha,
    targetFiles,
  };
}

/**
 * Verifies an active, explicit human approval matching the proposal's current full content hash,
 * repository binding, full base commit SHA, and non-empty target file allowlist.
 */
export async function verifyApprovedProposalForExecution(
  uid: string,
  proposalId: string,
  client?: PoolClient
): Promise<{ proposal: FixProposal; approvalReview: FixProposalReview }> {
  const validProposalId = assertValidUuid(proposalId, 'proposalId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      const pRes = await tx.query<FixProposalRow>(
        `SELECT * FROM fix_proposals WHERE id = $1 AND owner_uid = $2 FOR SHARE`,
        [validProposalId, verifiedUid]
      );
      const row = pRes.rows[0];
      if (!row) {
        throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Fix proposal not found.');
      }
      const { proposal } = verifyProposalRowIntegrity(row);

      const rRes = await tx.query<ReviewRow>(
        `SELECT * FROM fix_proposal_reviews
         WHERE proposal_id = $1 AND owner_uid = $2
           AND decision = 'APPROVED'
           AND approved_version = $3
           AND approved_content_hash = $4
         ORDER BY decided_at DESC
         LIMIT 1`,
        [validProposalId, verifiedUid, row.version, row.content_hash]
      );
      const approvalReview = rRes.rows[0];
      if (!approvalReview) {
        throw new AppError(
          403,
          'STALE_APPROVAL',
          'No matching approval record was found for the current proposal version and hash.'
        );
      }

      return {
        proposal,
        approvalReview: mapReviewRow(approvalReview),
      };
    },
    { client }
  );
}

export type ClaimExecutionResult =
  | {
      alreadyCompleted: true;
      execution: GitHubExecution;
    }
  | {
      alreadyCompleted: false;
      proposal: FixProposal;
      approvalReview: FixProposalReview;
      execution: GitHubExecution;
      leaseToken: string;
      repository: GitHubRepository;
      installation: GitHubInstallation;
      recoveredFromExpiredLease: boolean;
    };

/**
 * Atomic, short-lived transaction that claims an approved proposal for GitHub execution
 * using a random lease token and expiry. Releases all DB locks BEFORE any external HTTP call.
 *
 * Lock order: profiles (SHARE) -> fix_proposals (UPDATE) -> github_executions -> github_repositories (SHARE) -> github_installations (SHARE)
 */
export async function claimApprovedProposalForExecution(
  uid: string,
  input: {
    proposalId: string;
    repositoryId: string;
    leaseDurationMs?: number;
  },
  client?: PoolClient
): Promise<ClaimExecutionResult> {
  const validProposalId = assertValidUuid(input.proposalId, 'proposalId');
  const validRepoId = assertValidUuid(input.repositoryId, 'repositoryId');
  const leaseMs = Math.max(
    30_000,
    Math.min(300_000, input.leaseDurationMs ?? EXECUTION_LEASE_DURATION_MS)
  );

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      const pRes = await tx.query<FixProposalRow>(
        `SELECT * FROM fix_proposals WHERE id = $1 AND owner_uid = $2 FOR UPDATE`,
        [validProposalId, verifiedUid]
      );
      const row = pRes.rows[0];
      if (!row) {
        throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Fix proposal not found.');
      }

      const { proposal, normalizedBaseSha } = verifyProposalRowIntegrity(row);

      if (proposal.repositoryId !== validRepoId) {
        throw new AppError(
          409,
          'REPOSITORY_MISMATCH',
          'Approval was recorded for a different repository than the one requested.'
        );
      }

      const rRes = await tx.query<ReviewRow>(
        `SELECT * FROM fix_proposal_reviews
         WHERE proposal_id = $1 AND owner_uid = $2
           AND decision = 'APPROVED'
           AND approved_version = $3
           AND approved_content_hash = $4
         ORDER BY decided_at DESC
         LIMIT 1`,
        [validProposalId, verifiedUid, row.version, row.content_hash]
      );
      const reviewRow = rRes.rows[0];
      if (!reviewRow) {
        throw new AppError(
          403,
          'STALE_APPROVAL',
          'No matching approval record was found for the current proposal version and hash.'
        );
      }

      // Check if this approval review already produced an opened PR (never create duplicates)
      const completedRes = await tx.query<ExecutionRow>(
        `SELECT * FROM github_executions
         WHERE approval_review_id = $1 AND owner_uid = $2
           AND execution_status = 'pr_opened'
         LIMIT 1`,
        [reviewRow.id, verifiedUid]
      );
      if (completedRes.rows[0]) {
        return {
          alreadyCompleted: true,
          execution: mapExecutionRow(completedRes.rows[0]),
        };
      }

      // Check for active execution lease (live vs expired) using PostgreSQL now() (no JS clock skew)
      let recoveredFromExpiredLease = false;
      const activeRes = await tx.query<ExecutionRow & { is_lease_live: boolean }>(
        `SELECT *, (lease_expires_at IS NOT NULL AND lease_expires_at > now()) AS is_lease_live
         FROM github_executions
         WHERE proposal_id = $1 AND owner_uid = $2
           AND execution_status = ANY($3::text[])
         FOR UPDATE`,
        [validProposalId, verifiedUid, [...ACTIVE_EXECUTION_STATUSES]]
      );
      for (const activeRow of activeRes.rows) {
        if (activeRow.is_lease_live) {
          throw new AppError(
            409,
            'EXECUTION_IN_PROGRESS',
            'Another execution lease is currently active for this proposal.'
          );
        }
        await tx.query(
          `UPDATE github_executions
           SET execution_status = 'abandoned',
               safe_failure_message = 'Execution lease expired; superseded by a new reconciled recovery attempt.'
           WHERE id = $1 AND owner_uid = $2`,
          [activeRow.id, verifiedUid]
        );
        recoveredFromExpiredLease = true;
      }

      // Consistent global lock order:
      // profiles -> fix_proposals -> github_executions -> github_installations -> github_repositories
      const repoLookupRes = await tx.query<{ installation_record_id: string }>(
        `SELECT installation_record_id
         FROM github_repositories
         WHERE id = $1 AND owner_uid = $2`,
        [validRepoId, verifiedUid]
      );
      const initialInstallId = repoLookupRes.rows[0]?.installation_record_id;
      if (!initialInstallId) {
        throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Connected repository not found.');
      }

      const installRes = await tx.query<InstallationRow>(
        `SELECT * FROM github_installations
         WHERE id = $1 AND owner_uid = $2
         FOR SHARE`,
        [initialInstallId, verifiedUid]
      );
      const installRow = installRes.rows[0];
      if (!installRow) {
        throw new AppError(404, 'INSTALLATION_NOT_FOUND', 'GitHub App installation not found.');
      }
      assertInstallationStatusActive(installRow.status);

      const repoRes = await tx.query<RepoRow>(
        `SELECT * FROM github_repositories
         WHERE id = $1 AND owner_uid = $2
         FOR SHARE`,
        [validRepoId, verifiedUid]
      );
      const repoRow = repoRes.rows[0];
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
      if (repoRow.removed_at !== null) {
        throw new AppError(
          409,
          'REPOSITORY_REMOVED',
          'This repository is no longer accessible through the GitHub App installation.'
        );
      }

      const featureBranch = buildDeterministicFeatureBranchName(proposal.id, reviewRow.id);
      if (featureBranch === repoRow.default_branch) {
        throw new AppError(
          500,
          'UNSAFE_BRANCH_TARGET',
          'Refusing to write directly to the repository default branch.'
        );
      }

      const leaseToken = crypto.randomUUID();
      const diffHash = crypto.createHash('sha256').update(proposal.unifiedDiff!).digest('hex');

      try {
        const execRes = await tx.query<ExecutionRow>(
          `INSERT INTO github_executions (
             owner_uid, proposal_id, repository_id, approval_review_id,
             base_branch, base_commit_sha, feature_branch, diff_hash,
             execution_status, lease_token, lease_expires_at, heartbeat_at
           )
           VALUES (
             $1, $2, $3, $4,
             $5, $6, $7, $8,
             'pending', $9::uuid, now() + ($10::int * interval '1 millisecond'), now()
           )
           RETURNING *`,
          [
            verifiedUid,
            proposal.id,
            repoRow.id,
            reviewRow.id,
            repoRow.default_branch,
            normalizedBaseSha,
            featureBranch,
            diffHash,
            leaseToken,
            leaseMs,
          ]
        );

        return {
          alreadyCompleted: false,
          proposal,
          approvalReview: mapReviewRow(reviewRow),
          execution: mapExecutionRow(execRes.rows[0]!),
          leaseToken,
          repository: mapRepoRow(repoRow),
          installation: mapInstallationRow(installRow),
          recoveredFromExpiredLease,
        };
      } catch (err) {
        const pgErr = err as { code?: string; constraint?: string };
        if (pgErr?.code === '23505' && pgErr.constraint === 'idx_github_exec_active_proposal') {
          throw new AppError(
            409,
            'EXECUTION_IN_PROGRESS',
            'Another execution lease is currently active for this proposal.'
          );
        }
        if (pgErr?.code === '23505' && pgErr.constraint === 'idx_github_exec_single_pr_per_approval') {
          throw new AppError(
            409,
            'PR_ALREADY_OPENED',
            'A pull request has already been opened for this approval.'
          );
        }
        throw err;
      }
    },
    { client }
  );
}
