import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  FixProposal,
  FixProposalReview,
  ProposalStatus,
  ReviewDecision,
} from '@/types/domain';
import {
  assertActiveProfile,
  assertValidUuid,
  withVerifiedUserTransaction,
} from '@/lib/db/guards';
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

export function computeProposalContentHash(input: {
  title: string;
  problem: string;
  proposedChange: string;
  targetFiles: string[];
  unifiedDiff: string | null;
  repositoryId: string | null;
  baseCommitSha: string | null;
}): string {
  const canonical = JSON.stringify({
    title: input.title,
    problem: input.problem,
    proposedChange: input.proposedChange,
    targetFiles: [...input.targetFiles].sort(),
    unifiedDiff: input.unifiedDiff ?? '',
    repositoryId: input.repositoryId ?? '',
    baseCommitSha: input.baseCommitSha ?? '',
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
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
  const targetFiles = input.targetFiles ?? [];
  const unifiedDiff = input.unifiedDiff ?? null;
  const baseCommitSha = input.baseCommitSha ?? null;
  const status = input.initialStatus ?? 'PENDING_APPROVAL';

  const contentHash = computeProposalContentHash({
    title: input.title,
    problem: input.problem,
    proposedChange: input.proposedChange,
    targetFiles,
    unifiedDiff,
    repositoryId: validRepoId,
    baseCommitSha,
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
          baseCommitSha,
          input.title.slice(0, 240),
          input.problem.slice(0, 4000),
          input.proposedChange.slice(0, 12000),
          input.expectedBenefit.slice(0, 2000),
          input.relevantContext ? input.relevantContext.slice(0, 16000) : null,
          input.risks.slice(0, 2000),
          input.validationPlan.slice(0, 2000),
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

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      // Row-level exclusive lock prevents concurrent double-approval / stale-state races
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
          options.comments ? options.comments.slice(0, 2000) : null,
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

/**
 * Verifies an active, explicit human approval matching the proposal's current content hash
 * immediately before any external GitHub write.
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
      const proposal = pRes.rows[0];
      if (!proposal) {
        throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Fix proposal not found.');
      }
      if (proposal.status !== 'APPROVED') {
        throw new AppError(
          403,
          'APPROVAL_REQUIRED',
          'Explicit human approval is required before executing any GitHub write.'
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
        [validProposalId, verifiedUid, proposal.version, proposal.content_hash]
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
        proposal: mapProposalRow(proposal),
        approvalReview: mapReviewRow(approvalReview),
      };
    },
    { client }
  );
}
