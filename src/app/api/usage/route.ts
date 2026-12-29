import { authenticateRequest } from '@/lib/auth/session';
import { getUsageSummary } from '@/lib/db/repositories/usage';
import { jsonError, jsonOk } from '@/lib/security/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const usage = await getUsageSummary(auth.user.uid);
    return jsonOk({ usage });
  } catch (err) {
    return jsonError(err, 'usage_get');
  }
}
