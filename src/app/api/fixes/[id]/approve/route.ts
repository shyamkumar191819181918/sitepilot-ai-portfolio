import { authenticateRequest } from '@/lib/auth/session';
import { approveProposal } from '@/lib/db/repositories/fixes';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { parseOrThrow, reviewDecisionSchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    let rawBody: unknown = {};
    try {
      rawBody = await readBoundedJson(request, 8 * 1024);
    } catch (err) {
      if (!(err instanceof AppError && err.code === 'EMPTY_BODY')) throw err;
    }
    const body = parseOrThrow(reviewDecisionSchema, rawBody);
    const result = await approveProposal(auth.user.uid, id, body);
    return jsonOk(result);
  } catch (err) {
    return jsonError(err, 'fix_approve_post');
  }
}
