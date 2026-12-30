import { authenticateRequest } from '@/lib/auth/session';
import { getFindingById } from '@/lib/db/repositories/scans';
import { listAIRecommendations } from '@/lib/db/repositories/ai';
import {
  assertInstallationStatusActive,
  getGitHubRepositoryWithInstallation,
} from '@/lib/db/repositories/github';
import { createFixProposal, listFixProposals } from '@/lib/db/repositories/fixes';
import {
  assertGitHubReadPermission,
  getBranchHeadSha,
  mintInstallationAccessToken,
} from '@/lib/github/app-client';
import { validateTargetFileList } from '@/lib/github/path-guard';
import { scanTextForSecrets } from '@/lib/security/secret-scan';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { createFixProposalSchema, parseOrThrow } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const proposals = await listFixProposals(auth.user.uid, { findingId: id });
    return jsonOk({ proposals });
  } catch (err) {
    return jsonError(err, 'finding_fix_get');
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const found = await getFindingById(auth.user.uid, id);
    if (!found) {
      throw new AppError(404, 'FINDING_NOT_FOUND', 'Finding not found.');
    }

    let rawBody: unknown = {};
    try {
      rawBody = await readBoundedJson(request, 96 * 1024);
    } catch (err) {
      if (!(err instanceof AppError && err.code === 'EMPTY_BODY')) throw err;
    }

    const body = parseOrThrow(createFixProposalSchema, rawBody);
    const hasDiff = Boolean(body.unifiedDiff && body.unifiedDiff.trim().length > 0);

    // Finding A7: scan client-supplied unified diffs for secrets BEFORE storage
    if (hasDiff && body.unifiedDiff) {
      const secretHits = scanTextForSecrets(body.unifiedDiff);
      if (secretHits.length > 0) {
        throw new AppError(
          422,
          'SECRET_DETECTED_IN_PATCH',
          `Proposal blocked: ${secretHits.length} potential secret pattern(s) detected in the unified diff.`
        );
      }
    }

    const targetFiles = validateTargetFileList(body.targetFiles ?? [], {
      requireNonEmpty: hasDiff,
      maxFiles: 20,
    });

    // Finding 2 & A7: NEVER trust client-supplied baseCommitSha.
    // When a repository is selected (always required for unified diffs), fetch
    // the authoritative full HEAD commit SHA server-side from GitHub.
    let authoritativeBaseSha: string | null = null;
    if (body.repositoryId) {
      const bundle = await getGitHubRepositoryWithInstallation(auth.user.uid, body.repositoryId);
      if (!bundle) {
        throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Connected repository not found.');
      }
      if (bundle.repository.removedAt !== null) {
        throw new AppError(
          409,
          'REPOSITORY_REMOVED',
          'This repository is no longer accessible through the GitHub installation.'
        );
      }
      assertInstallationStatusActive(bundle.installation.status);

      const { token, permissions } = await mintInstallationAccessToken(
        bundle.installation.installationId
      );
      assertGitHubReadPermission(permissions);
      authoritativeBaseSha = await getBranchHeadSha(
        token,
        bundle.repository.fullName,
        bundle.repository.defaultBranch
      );
    } else if (hasDiff) {
      throw new AppError(
        400,
        'REPOSITORY_REQUIRED',
        'A connected repository is required when submitting a unified diff.'
      );
    }

    const recs = body.recommendationId
      ? (await listAIRecommendations(auth.user.uid, id)).filter((r) => r.id === body.recommendationId)
      : await listAIRecommendations(auth.user.uid, id);
    const latestRec = recs[0];

    const proposal = await createFixProposal(auth.user.uid, {
      findingId: id,
      recommendationId: latestRec?.id ?? body.recommendationId ?? null,
      repositoryId: body.repositoryId ?? null,
      baseCommitSha: authoritativeBaseSha,
      title: body.title ?? `Fix: ${found.finding.title}`,
      problem: body.problem ?? found.finding.description,
      proposedChange:
        body.proposedChange ??
        latestRec?.structuredRecommendation.proposedImprovement ??
        found.finding.recommendedAction,
      expectedBenefit:
        body.expectedBenefit ??
        latestRec?.expectedImpact ??
        `Addresses "${found.finding.ruleId}" in ${found.finding.category}.`,
      relevantContext: body.relevantContext ?? found.finding.affectedElement ?? null,
      risks:
        body.risks ??
        (latestRec?.structuredRecommendation.risks.join(' ') ||
          'Review proposed changes carefully and verify no visual or functional regressions occur.'),
      validationPlan:
        body.validationPlan ??
        latestRec?.validationPlan ??
        `Re-run a ${found.scan.deviceProfile} scan on ${found.finding.affectedUrl} and verify "${found.finding.ruleId}".`,
      targetFiles,
      unifiedDiff: hasDiff ? body.unifiedDiff! : null,
      initialStatus: body.submitForApproval === false ? 'DRAFT' : 'PENDING_APPROVAL',
    });

    return jsonOk({ proposal }, 201);
  } catch (err) {
    return jsonError(err, 'finding_fix_post');
  }
}
