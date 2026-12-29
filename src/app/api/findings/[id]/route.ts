import { authenticateRequest } from '@/lib/auth/session';
import { getFindingById } from '@/lib/db/repositories/scans';
import { listAIExplanations, listAIRecommendations } from '@/lib/db/repositories/ai';
import { listFixProposals } from '@/lib/db/repositories/fixes';
import { jsonError, jsonOk } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';

export const dynamic = 'force-dynamic';

export async function GET(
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
    const [explanations, recommendations, proposals] = await Promise.all([
      listAIExplanations(auth.user.uid, id),
      listAIRecommendations(auth.user.uid, id),
      listFixProposals(auth.user.uid, { findingId: id }),
    ]);
    return jsonOk({
      finding: found.finding,
      scan: found.scan,
      explanations,
      recommendations,
      proposals,
    });
  } catch (err) {
    return jsonError(err, 'finding_detail_get');
  }
}
