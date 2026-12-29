import { authenticateRequest } from '@/lib/auth/session';
import { listFixProposals } from '@/lib/db/repositories/fixes';
import { jsonError, jsonOk } from '@/lib/security/http';
import type { ProposalStatus } from '@/types/domain';

export const dynamic = 'force-dynamic';

const VALID_STATUSES = new Set<ProposalStatus>([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
]);

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const statusParam = new URL(request.url).searchParams.get('status');
    const status =
      statusParam && VALID_STATUSES.has(statusParam as ProposalStatus)
        ? (statusParam as ProposalStatus)
        : undefined;
    const proposals = await listFixProposals(auth.user.uid, { status });
    return jsonOk({ proposals });
  } catch (err) {
    return jsonError(err, 'fixes_get');
  }
}
