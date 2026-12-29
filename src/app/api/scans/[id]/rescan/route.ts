import { authenticateRequest } from '@/lib/auth/session';
import { getScanReport } from '@/lib/db/repositories/scans';
import { executeScanRequest } from '@/lib/scanner/service';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { parseOrThrow, rescanSchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const previous = await getScanReport(auth.user.uid, id);
    if (!previous) {
      throw new AppError(404, 'SCAN_NOT_FOUND', 'Original scan not found.');
    }

    let rawBody: unknown = {};
    try {
      rawBody = await readBoundedJson(request, 8 * 1024);
    } catch (err) {
      if (!(err instanceof AppError && err.code === 'EMPTY_BODY')) {
        throw err;
      }
    }

    const body = parseOrThrow(rescanSchema, rawBody);
    const result = await executeScanRequest(auth.user.uid, {
      siteId: previous.scan.siteId,
      url: previous.scan.submittedUrl,
      device: body.device ?? previous.scan.deviceProfile,
      rescanOfScanId: previous.scan.id,
      idempotencyKey: body.idempotencyKey ?? null,
    });
    return jsonOk(result, 201);
  } catch (err) {
    return jsonError(err, 'scan_rescan_post');
  }
}
