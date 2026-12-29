import { authenticateRequest } from '@/lib/auth/session';
import { getFixProposalWithHistory } from '@/lib/db/repositories/fixes';
import { listGitHubExecutionsByProposal } from '@/lib/db/repositories/github';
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
    const data = await getFixProposalWithHistory(auth.user.uid, id);
    if (!data) {
      throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Fix proposal not found.');
    }
    const executions = await listGitHubExecutionsByProposal(auth.user.uid, id);
    return jsonOk({ ...data, executions });
  } catch (err) {
    return jsonError(err, 'fix_detail_get');
  }
}
