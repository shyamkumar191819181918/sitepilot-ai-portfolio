import { authenticateRequest } from '@/lib/auth/session';
import { archiveSite, getSiteById, updateSite } from '@/lib/db/repositories/sites';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { parseOrThrow, updateSiteSchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const url = new URL(request.url);
    const includeArchived = url.searchParams.get('includeArchived') === 'true';
    const site = await getSiteById(auth.user.uid, id, { includeArchived });
    if (!site) {
      throw new AppError(404, 'SITE_NOT_FOUND', 'Website not found.');
    }
    return jsonOk({ site });
  } catch (err) {
    return jsonError(err, 'site_detail_get');
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const body = parseOrThrow(updateSiteSchema, await readBoundedJson(request, 16 * 1024));
    const site = await updateSite(auth.user.uid, id, body);
    return jsonOk({ site });
  } catch (err) {
    return jsonError(err, 'site_detail_patch');
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    // Soft archival only — preserves historical scans and reserves canonical URL
    const site = await archiveSite(auth.user.uid, id);
    return jsonOk({ site, archived: true });
  } catch (err) {
    return jsonError(err, 'site_detail_delete');
  }
}
