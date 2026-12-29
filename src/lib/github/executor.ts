import crypto from 'node:crypto';
import { applyPatch, parsePatch } from 'diff';
import type { GitHubExecution } from '@/types/domain';
import { verifyApprovedProposalForExecution } from '@/lib/db/repositories/fixes';
import {
  createGitHubExecution,
  getGitHubRepositoryWithInstallation,
  updateGitHubExecution,
} from '@/lib/db/repositories/github';
import { scanTextForSecrets } from '@/lib/security/secret-scan';
import { AppError } from '@/lib/utils/errors';
import {
  commitSingleFileToBranch,
  createFeatureBranch,
  getBranchHeadSha,
  getRepositoryFileContent,
  mintInstallationAccessToken,
  openPullRequest,
} from './app-client';

function buildSafeFeatureBranchName(proposalId: string): string {
  const shortId = proposalId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase();
  const stamp = Date.now().toString(36);
  return `sitepilot/fix-${shortId}-${stamp}`;
}

/**
 * Controlled human-approved GitHub execution pipeline (Section 13.5).
 *
 * Enforces:
 * - Explicit recorded human approval matching current proposal version & content hash
 * - Active repository ownership & installation permissions
 * - Base commit SHA freshness check (rejects stale approvals!)
 * - Secret scan across the unified diff and resulting file contents
 * - Feature branch creation ONLY (NEVER modifies default branch, NEVER auto-merges)
 */
export async function executeApprovedProposalOnGitHub(
  uid: string,
  input: {
    proposalId: string;
    repositoryId: string;
    expectedBaseCommitSha?: string;
    prTitle?: string;
  }
): Promise<GitHubExecution> {
  // 1. Verify active explicit approval tied to current content hash
  const { proposal, approvalReview } = await verifyApprovedProposalForExecution(
    uid,
    input.proposalId
  );

  if (!proposal.unifiedDiff || !proposal.unifiedDiff.trim()) {
    throw new AppError(
      400,
      'MISSING_UNIFIED_DIFF',
      'This approved proposal does not contain a unified diff to apply.'
    );
  }

  // 2. Scan diff for potential secrets BEFORE calling any GitHub write endpoint
  const diffSecrets = scanTextForSecrets(proposal.unifiedDiff);
  if (diffSecrets.length > 0) {
    throw new AppError(
      422,
      'SECRET_DETECTED_IN_PATCH',
      `Execution blocked: ${diffSecrets.length} potential secret pattern(s) detected in the proposed diff.`
    );
  }

  // 3. Verify repository ownership & active GitHub App installation
  const repoBundle = await getGitHubRepositoryWithInstallation(uid, input.repositoryId);
  if (!repoBundle) {
    throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Connected repository not found.');
  }
  const { repository, installation } = repoBundle;
  if (installation.status !== 'active') {
    throw new AppError(
      409,
      'INSTALLATION_INACTIVE',
      'The GitHub App installation is not active.'
    );
  }
  if (proposal.repositoryId && proposal.repositoryId !== repository.id) {
    throw new AppError(
      409,
      'REPOSITORY_MISMATCH',
      'Approval was recorded for a different repository.'
    );
  }

  // 4. Mint short-lived installation token server-side
  const { token, permissions } = await mintInstallationAccessToken(installation.installationId);
  if (permissions.contents !== 'write' || permissions.pull_requests !== 'write') {
    throw new AppError(
      403,
      'GITHUB_INSUFFICIENT_PERMISSIONS',
      'GitHub App requires contents:write and pull_requests:write permissions.'
    );
  }

  // 5. Verify base branch commit freshness
  const currentHeadSha = await getBranchHeadSha(
    token,
    repository.fullName,
    repository.defaultBranch
  );
  const approvedBaseSha = input.expectedBaseCommitSha ?? proposal.baseCommitSha;
  if (approvedBaseSha && !currentHeadSha.startsWith(approvedBaseSha) && approvedBaseSha !== currentHeadSha) {
    throw new AppError(
      409,
      'STALE_BASE_COMMIT',
      'The repository default branch has moved since this proposal was approved. Regenerate and re-approve before executing.'
    );
  }

  // 6. Parse unified diff & guard against touching unauthorized paths
  const parsedPatches = parsePatch(proposal.unifiedDiff);
  if (parsedPatches.length === 0) {
    throw new AppError(400, 'INVALID_UNIFIED_DIFF', 'Unable to parse unified diff.');
  }

  const allowedFiles = new Set(proposal.targetFiles.map((p) => p.replace(/^\/+/, '')));
  const featureBranch = buildSafeFeatureBranchName(proposal.id);
  if (featureBranch === repository.defaultBranch) {
    throw new AppError(500, 'UNSAFE_BRANCH_TARGET', 'Refusing to write directly to default branch.');
  }

  const diffHash = crypto.createHash('sha256').update(proposal.unifiedDiff).digest('hex');

  const execution = await createGitHubExecution(uid, {
    proposalId: proposal.id,
    repositoryId: repository.id,
    approvalReviewId: approvalReview.id,
    baseBranch: repository.defaultBranch,
    baseCommitSha: currentHeadSha,
    featureBranch,
    diffHash,
  });

  try {
    // 7. Create isolated feature branch
    await createFeatureBranch(token, repository.fullName, featureBranch, currentHeadSha);
    await updateGitHubExecution(uid, execution.id, { executionStatus: 'branch_created' });

    // 8. Apply ONLY approved file patches & rescan resulting content
    let latestCommitSha = currentHeadSha;
    for (const filePatch of parsedPatches) {
      const targetPath = (filePatch.newFileName ?? filePatch.oldFileName ?? '')
        .replace(/^[ab]\//, '')
        .replace(/^\/+/, '');
      if (!targetPath || targetPath.includes('..') || targetPath.includes('\\')) {
        throw new AppError(400, 'INVALID_PATCH_PATH', 'Patch contains an unsafe target path.');
      }
      if (allowedFiles.size > 0 && !allowedFiles.has(targetPath)) {
        throw new AppError(
          403,
          'UNAPPROVED_FILE_IN_PATCH',
          `Patch modifies "${targetPath}" which is not in the approved target file list.`
        );
      }

      const existing = await getRepositoryFileContent(
        token,
        repository.fullName,
        targetPath,
        currentHeadSha
      );

      const patchedContent = applyPatch(existing.content, filePatch);
      if (patchedContent === false) {
        throw new AppError(
          409,
          'PATCH_APPLY_FAILED',
          `Could not cleanly apply the approved diff to "${targetPath}".`
        );
      }

      const fileSecrets = scanTextForSecrets(patchedContent);
      if (fileSecrets.length > 0) {
        throw new AppError(
          422,
          'SECRET_DETECTED_IN_RESULT',
          `Execution halted: resulting content of "${targetPath}" matched a secret pattern.`
        );
      }

      const commit = await commitSingleFileToBranch(token, repository.fullName, {
        branch: featureBranch,
        path: targetPath,
        content: patchedContent,
        message: `fix(sitepilot): ${proposal.title.slice(0, 72)}`,
        currentFileSha: existing.sha,
      });
      latestCommitSha = commit.commitSha;
    }

    await updateGitHubExecution(uid, execution.id, {
      executionStatus: 'committed',
      commitSha: latestCommitSha,
    });

    // 9. Open Pull Request (NEVER auto-merge)
    const pr = await openPullRequest(token, repository.fullName, {
      title: input.prTitle ?? `SitePilot AI: ${proposal.title}`.slice(0, 120),
      body: [
        '## Summary',
        proposal.problem,
        '',
        '## Proposed Change',
        proposal.proposedChange,
        '',
        '## Validation Plan',
        proposal.validationPlan,
        '',
        '## Audit Trail',
        `- Proposal ID: \`${proposal.id}\``,
        `- Approval Review ID: \`${approvalReview.id}\``,
        `- Approved Content Hash: \`${proposal.contentHash}\``,
        `- Base Commit: \`${currentHeadSha}\``,
        '',
        '> Opened automatically after explicit human approval in SitePilot AI. This PR will never be auto-merged.',
      ].join('\n'),
      headBranch: featureBranch,
      baseBranch: repository.defaultBranch,
    });

    return updateGitHubExecution(uid, execution.id, {
      executionStatus: 'pr_opened',
      commitSha: latestCommitSha,
      prNumber: pr.number,
      prUrl: pr.htmlUrl,
    });
  } catch (err) {
    const safeMsg =
      err instanceof AppError
        ? err.message
        : 'GitHub execution failed while applying the approved change.';
    await updateGitHubExecution(uid, execution.id, {
      executionStatus: 'failed',
      safeFailureMessage: safeMsg,
    });
    throw err;
  }
}
