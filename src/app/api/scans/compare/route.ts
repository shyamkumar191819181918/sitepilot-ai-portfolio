import { authenticateRequest } from '@/lib/auth/session';
import { compareScans } from '@/lib/db/repositories/scans';
import { jsonError, jsonOk } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const url = new URL(request.url);
    const baseline = url.searchParams.get('baseline');
    const current = url.searchParams.get('current');
    if (!baseline || !current) {
      throw new AppError(
        400,
        'MISSING_COMPARISON_PARAMS',
        'Both "baseline" and "current" scan UUID query parameters are required.'
      );
    }
    const comparison = await compareScans(auth.user.uid, baseline, current);
    return jsonOk({ comparison });
  } catch (err) {
    return jsonError(err, 'scans_compare_get');
  }
}
