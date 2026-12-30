import { applyPatch, parsePatch, type StructuredPatch } from 'diff';
import type { GitHubExecution } from '@/types/domain';
import { claimApprovedProposalForExecution } from '@/lib/db/repositories/fixes';
import {
  assertActiveExecutionLease,
  updateGitHubExecutionFenced,
} from '@/lib/db/repositories/github';
import { scanTextForSecrets } from '@/lib/security/secret-scan';
import { AppError } from '@/lib/utils/errors';
import {
  normalizeAndValidateRepoPath,
  normalizeFullCommitSha,
  validateBranchName,
  validateTargetFileList,
} from './path-guard';
import {
  assertGitHubWritePermissions,
  commitSingleFileToBranch,
  createFeatureBranch,
  findPullRequestByHeadBranch,
  getBranchHeadSha,
  getBranchHeadShaOrNull,
  getRepositoryFileContent,
  mintInstallationAccessToken,
  openPullRequest,
} from './app-client';

function stripDiffPrefix(
  rawName: string | undefined,
  expectedPrefix: 'a/' | 'b/'
): string {
  if (!rawName) return '';
  if (rawName === '/dev/null') return '/dev/null';
  if (!rawName.startsWith(expectedPrefix)) {
    throw new AppError(
      400,
      'INVALID_PATCH_HEADERS',
      `Patch header "${rawName}" must start with "${expectedPrefix}".`
    );
  }
  return rawName.slice(2);
}

/**
 * Strictly parses and authorizes every file patch in a unified diff against the
 * approved non-empty target-file allowlist.
 *
 * For this controlled-fix version, ONLY modifications to existing approved files
 * are allowed. Additions, deletions, renames, `/dev/null` entries, duplicate patches,
 * and path mismatches are rejected.
 */
export function parseAndAuthorizeUnifiedDiff(
  unifiedDiff: string,
  approvedTargetFiles: readonly string[]
): Array<{ targetPath: string; filePatch: StructuredPatch }> {
  const normalizedAllowed = validateTargetFileList(approvedTargetFiles, {
    requireNonEmpty: true,
    maxFiles: 20,
  });
  const allowedSet = new Set(normalizedAllowed);

  const parsedPatches = parsePatch(unifiedDiff);
  if (parsedPatches.length === 0) {
    throw new AppError(400, 'INVALID_UNIFIED_DIFF', 'Unable to parse unified diff.');
  }

  const seenPaths = new Set<string>();
  const result: Array<{ targetPath: string; filePatch: StructuredPatch }> = [];

  for (const filePatch of parsedPatches) {
    const rawOld = stripDiffPrefix(filePatch.oldFileName, 'a/');
    const rawNew = stripDiffPrefix(filePatch.newFileName, 'b/');

    if (!rawOld || !rawNew) {
      throw new AppError(
        400,
        'INVALID_PATCH_HEADERS',
        'Patch is missing required old/new file headers.'
      );
    }

    if (rawOld === '/dev/null' || rawNew === '/dev/null') {
      throw new AppError(
        400,
        'UNSUPPORTED_PATCH_OPERATION',
        'File additions and deletions (/dev/null) are not supported in controlled fixes.'
      );
    }

    const cleanOld = normalizeAndValidateRepoPath(rawOld);
    const cleanNew = normalizeAndValidateRepoPath(rawNew);

    if (cleanOld !== cleanNew) {
      throw new AppError(
        400,
        'UNSUPPORTED_PATCH_OPERATION',
        `File renames are not supported ("${cleanOld}" -> "${cleanNew}").`
      );
    }

    if (seenPaths.has(cleanNew)) {
      throw new AppError(
        400,
        'DUPLICATE_PATCH_TARGET',
        `Duplicate patch entries targeting "${cleanNew}" are not allowed.`
      );
    }
    seenPaths.add(cleanNew);

    if (!allowedSet.has(cleanNew)) {
      throw new AppError(
        403,
        'UNAPPROVED_FILE_IN_PATCH',
        `Patch modifies "${cleanNew}" which is not in the approved target file list.`
      );
    }

    result.push({ targetPath: cleanNew, filePatch });
  }

  return result;
}

/**
 * Controlled human-approved GitHub execution pipeline (Hardened for F2, F3, F4, A4, A6, A9).
 *
 * Enforces:
 * - Atomic DB execution-lease claim (no PostgreSQL transaction held across HTTP requests)
 * - Exact authoritative server-recorded base commit SHA (never accepts client overrides)
 * - Non-empty strict target-file allowlist (modifications to existing files only)
 * - Secret scanning on diff and resulting file contents
 * - Pre-phase lease + APPROVED-status fencing before every remote GitHub write phase
 * - Deterministic branch name + remote state reconciliation for safe recovery
 * - NEVER modifies the default branch, NEVER auto-merges pull requests
 */
export async function executeApprovedProposalOnGitHub(
  uid: string,
  input: {
    proposalId: string;
    repositoryId: string;
    prTitle?: string;
  }
): Promise<GitHubExecution> {
  // 1. Atomically claim the approved proposal with a random expiring lease
  const claim = await claimApprovedProposalForExecution(uid, {
    proposalId: input.proposalId,
    repositoryId: input.repositoryId,
  });

  if (claim.alreadyCompleted) {
    return claim.execution;
  }

  const {
    proposal,
    approvalReview,
    execution,
    leaseToken,
    repository,
    installation,
  } = claim;

  let currentStatus = execution.executionStatus;

  const failLeaseSafely = async (err: unknown): Promise<never> => {
    const safeMsg =
      err instanceof AppError
        ? err.message
        : 'GitHub execution failed while applying the approved change.';
    if (
      currentStatus === 'pending' ||
      currentStatus === 'branch_created' ||
      currentStatus === 'committed'
    ) {
      await updateGitHubExecutionFenced(uid, {
        executionId: execution.id,
        leaseToken,
        expectedStatuses: [currentStatus],
        nextStatus: 'failed',
        safeFailureMessage: safeMsg,
      }).catch(() => undefined);
    }
    throw err;
  };

  try {
    // 2. Scan diff for potential secrets BEFORE calling any GitHub write endpoint
    const diffSecrets = scanTextForSecrets(proposal.unifiedDiff!);
    if (diffSecrets.length > 0) {
      throw new AppError(
        422,
        'SECRET_DETECTED_IN_PATCH',
        `Execution blocked: ${diffSecrets.length} potential secret pattern(s) detected in the proposed diff.`
      );
    }

    // 3. Strictly parse & authorize unified diff against non-empty target allowlist
    const authorizedPatches = parseAndAuthorizeUnifiedDiff(
      proposal.unifiedDiff!,
      proposal.targetFiles
    );

    const featureBranch = validateBranchName(execution.featureBranch);
    if (featureBranch === repository.defaultBranch) {
      throw new AppError(
        500,
        'UNSAFE_BRANCH_TARGET',
        'Refusing to write directly to the default branch.'
      );
    }

    // 4. Mint short-lived installation token and verify actual permissions
    const { token, permissions } = await mintInstallationAccessToken(
      installation.installationId
    );
    assertGitHubWritePermissions(permissions);

    // 5. Reconcile any existing PR for this deterministic branch FIRST (handles crash after PR open)
    const existingPr = await findPullRequestByHeadBranch(
      token,
      repository.fullName,
      featureBranch
    );
    if (existingPr) {
      await assertActiveExecutionLease(uid, {
        executionId: execution.id,
        leaseToken,
        proposalId: proposal.id,
        expectedVersion: proposal.version,
        expectedContentHash: proposal.contentHash,
      });
      // Walk legal transition chain to terminal pr_opened
      if (currentStatus === 'pending') {
        await updateGitHubExecutionFenced(uid, {
          executionId: execution.id,
          leaseToken,
          expectedStatuses: ['pending'],
          nextStatus: 'branch_created',
        });
        currentStatus = 'branch_created';
      }
      return updateGitHubExecutionFenced(uid, {
        executionId: execution.id,
        leaseToken,
        expectedStatuses: [currentStatus],
        nextStatus: 'pr_opened',
        commitSha: existingPr.headSha ?? undefined,
        prNumber: existingPr.number,
        prUrl: existingPr.htmlUrl,
      });
    }

    // 6. Verify exact authoritative base commit SHA (NO client override!)
    const approvedBaseSha = normalizeFullCommitSha(proposal.baseCommitSha);
    const currentHeadSha = await getBranchHeadSha(
      token,
      repository.fullName,
      repository.defaultBranch
    );
    if (currentHeadSha !== approvedBaseSha) {
      throw new AppError(
        409,
        'STALE_BASE_COMMIT',
        'The repository default branch has moved since this proposal was approved. Regenerate and re-approve before executing.'
      );
    }

    // 7. Create or reconcile deterministic feature branch
    await assertActiveExecutionLease(uid, {
      executionId: execution.id,
      leaseToken,
      proposalId: proposal.id,
      expectedVersion: proposal.version,
      expectedContentHash: proposal.contentHash,
    });

    const existingBranchSha = await getBranchHeadShaOrNull(
      token,
      repository.fullName,
      featureBranch
    );
    if (!existingBranchSha) {
      await createFeatureBranch(
        token,
        repository.fullName,
        featureBranch,
        approvedBaseSha
      );
    }

    await updateGitHubExecutionFenced(uid, {
      executionId: execution.id,
      leaseToken,
      expectedStatuses: ['pending'],
      nextStatus: 'branch_created',
    });
    currentStatus = 'branch_created';

    // 8. Apply ONLY approved file patches; re-read feature branch state for idempotent recovery
    let latestCommitSha = existingBranchSha ?? approvedBaseSha;
    let appliedAnyCommit = false;

    for (const { targetPath, filePatch } of authorizedPatches) {
      await assertActiveExecutionLease(uid, {
        executionId: execution.id,
        leaseToken,
        proposalId: proposal.id,
        expectedVersion: proposal.version,
        expectedContentHash: proposal.contentHash,
      });

      const baseFile = await getRepositoryFileContent(
        token,
        repository.fullName,
        targetPath,
        approvedBaseSha
      );

      const expectedPatchedContent = applyPatch(baseFile.content, filePatch);
      if (expectedPatchedContent === false) {
        throw new AppError(
          409,
          'PATCH_APPLY_FAILED',
          `Could not cleanly apply the approved diff to "${targetPath}".`
        );
      }

      const fileSecrets = scanTextForSecrets(expectedPatchedContent);
      if (fileSecrets.length > 0) {
        throw new AppError(
          422,
          'SECRET_DETECTED_IN_RESULT',
          `Execution halted: resulting content of "${targetPath}" matched a secret pattern.`
        );
      }

      // If recovering on an existing branch, check whether this file was already committed
      let currentBranchFileSha = baseFile.sha;
      if (existingBranchSha) {
        const branchFile = await getRepositoryFileContent(
          token,
          repository.fullName,
          targetPath,
          featureBranch
        );
        if (branchFile.content === expectedPatchedContent) {
          // Already applied cleanly on the deterministic branch during an interrupted attempt
          continue;
        }
        currentBranchFileSha = branchFile.sha;
      }

      const commit = await commitSingleFileToBranch(token, repository.fullName, {
        branch: featureBranch,
        path: targetPath,
        content: expectedPatchedContent,
        message: `fix(sitepilot): ${proposal.title.slice(0, 72)}`,
        currentFileSha: currentBranchFileSha,
      });
      latestCommitSha = commit.commitSha;
      appliedAnyCommit = true;
    }

    if (!appliedAnyCommit && (!existingBranchSha || existingBranchSha === approvedBaseSha)) {
      throw new AppError(
        409,
        'NO_CHANGES_APPLIED',
        'No file changes were committed to the feature branch; refusing to open a pull request.'
      );
    }

    await updateGitHubExecutionFenced(uid, {
      executionId: execution.id,
      leaseToken,
      expectedStatuses: ['branch_created'],
      nextStatus: 'committed',
      commitSha: latestCommitSha,
    });
    currentStatus = 'committed';

    // 9. Re-check lease + PR existence immediately before opening Pull Request (NEVER auto-merge)
    await assertActiveExecutionLease(uid, {
      executionId: execution.id,
      leaseToken,
      proposalId: proposal.id,
      expectedVersion: proposal.version,
      expectedContentHash: proposal.contentHash,
    });

    const raceCheckPr = await findPullRequestByHeadBranch(
      token,
      repository.fullName,
      featureBranch
    );
    const pr =
      raceCheckPr ??
      (await openPullRequest(token, repository.fullName, {
        title: input.prTitle ?? `SitePilot AI: ${proposal.title}`.slice(0, 120),
        body: [
          '## Summary',
          proposal.problem,
          '',
          '## Proposed Change',
          proposal.proposedChange,
          '',
          '## Expected Benefit',
          proposal.expectedBenefit,
          '',
          '## Validation Plan',
          proposal.validationPlan,
          '',
          '## Audit Trail',
          `- Proposal ID: \`${proposal.id}\``,
          `- Approval Review ID: \`${approvalReview.id}\``,
          `- Approved Content Hash: \`${proposal.contentHash}\``,
          `- Approved Base Commit: \`${approvedBaseSha}\``,
          '',
          '> Opened automatically after explicit human approval in SitePilot AI. This PR will never be auto-merged.',
        ].join('\n'),
        headBranch: featureBranch,
        baseBranch: repository.defaultBranch,
      }));

    return await updateGitHubExecutionFenced(uid, {
      executionId: execution.id,
      leaseToken,
      expectedStatuses: ['committed'],
      nextStatus: 'pr_opened',
      commitSha: latestCommitSha,
      prNumber: pr.number,
      prUrl: pr.htmlUrl,
    });
  } catch (err) {
    return failLeaseSafely(err);
  }
}
