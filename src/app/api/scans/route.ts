import { authenticateRequest } from '@/lib/auth/session';
import { listRecentScans } from '@/lib/db/repositories/scans';
import { executeScanRequest } from '@/lib/scanner/service';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { createScanSchema, parseOrThrow } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const scans = await listRecentScans(auth.user.uid, 30);
    return jsonOk({ scans });
  } catch (err) {
    return jsonError(err, 'scans_get');
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const body = parseOrThrow(createScanSchema, await readBoundedJson(request, 16 * 1024));
    const result = await executeScanRequest(auth.user.uid, {
      siteId: body.siteId,
      url: body.url,
      device: body.device,
      idempotencyKey: body.idempotencyKey ?? null,
    });
    return jsonOk(result, 201);
  } catch (err) {
    return jsonError(err, 'scans_post');
  }
}
