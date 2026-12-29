import { authenticateRequest } from '@/lib/auth/session';
import { listTopFindings } from '@/lib/db/repositories/scans';
import { jsonError, jsonOk } from '@/lib/security/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const findings = await listTopFindings(auth.user.uid, 20);
    return jsonOk({ findings });
  } catch (err) {
    return jsonError(err, 'findings_get');
  }
}
