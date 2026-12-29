import { authenticateRequest } from '@/lib/auth/session';
import { executeApprovedProposalOnGitHub } from '@/lib/github/executor';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { githubExecuteProposalSchema, parseOrThrow } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const body = parseOrThrow(
      githubExecuteProposalSchema,
      await readBoundedJson(request, 16 * 1024)
    );
    const execution = await executeApprovedProposalOnGitHub(auth.user.uid, {
      proposalId: id,
      repositoryId: body.repositoryId,
      expectedBaseCommitSha: body.expectedBaseCommitSha,
      prTitle: body.prTitle,
    });
    return jsonOk({ execution }, 201);
  } catch (err) {
    return jsonError(err, 'fix_execute_post');
  }
}
