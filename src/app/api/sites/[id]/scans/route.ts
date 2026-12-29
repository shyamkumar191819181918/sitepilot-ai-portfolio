import { authenticateRequest } from '@/lib/auth/session';
import { getSiteById } from '@/lib/db/repositories/sites';
import { listSiteScans } from '@/lib/db/repositories/scans';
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
    // Active owners can read historical scans from archived sites
    const site = await getSiteById(auth.user.uid, id, { includeArchived: true });
    if (!site) {
      throw new AppError(404, 'SITE_NOT_FOUND', 'Website not found.');
    }
    const scans = await listSiteScans(auth.user.uid, id);
    return jsonOk({ site, scans });
  } catch (err) {
    return jsonError(err, 'site_scans_get');
  }
}
