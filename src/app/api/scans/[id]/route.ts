import { authenticateRequest } from '@/lib/auth/session';
import { getScanReport } from '@/lib/db/repositories/scans';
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
    const report = await getScanReport(auth.user.uid, id);
    if (!report) {
      throw new AppError(404, 'SCAN_NOT_FOUND', 'Scan report not found.');
    }
    return jsonOk({ report });
  } catch (err) {
    return jsonError(err, 'scan_detail_get');
  }
}
