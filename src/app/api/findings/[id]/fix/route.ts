import { authenticateRequest } from '@/lib/auth/session';
import { getFindingById } from '@/lib/db/repositories/scans';
import { listAIRecommendations } from '@/lib/db/repositories/ai';
import { createFixProposal, listFixProposals } from '@/lib/db/repositories/fixes';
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
    const recs = body.recommendationId
      ? (await listAIRecommendations(auth.user.uid, id)).filter((r) => r.id === body.recommendationId)
      : await listAIRecommendations(auth.user.uid, id);
    const latestRec = recs[0];

    const proposal = await createFixProposal(auth.user.uid, {
      findingId: id,
      recommendationId: latestRec?.id ?? body.recommendationId ?? null,
      repositoryId: body.repositoryId ?? null,
      baseCommitSha: body.baseCommitSha ?? null,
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
      targetFiles: body.targetFiles ?? [],
      unifiedDiff: body.unifiedDiff ?? null,
      initialStatus: body.submitForApproval === false ? 'DRAFT' : 'PENDING_APPROVAL',
    });

    return jsonOk({ proposal }, 201);
  } catch (err) {
    return jsonError(err, 'finding_fix_post');
  }
}
