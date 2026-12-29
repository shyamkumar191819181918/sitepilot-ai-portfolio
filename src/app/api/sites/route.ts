import { authenticateRequest } from '@/lib/auth/session';
import { createSite, listSites } from '@/lib/db/repositories/sites';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { createSiteSchema, parseOrThrow } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    // Normal listing strictly excludes archived sites
    const sites = await listSites(auth.user.uid, { includeArchived: false });
    return jsonOk({ sites });
  } catch (err) {
    return jsonError(err, 'sites_get');
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const body = parseOrThrow(createSiteSchema, await readBoundedJson(request, 16 * 1024));
    const site = await createSite(auth.user.uid, {
      name: body.name,
      url: body.url,
    });
    return jsonOk({ site }, 201);
  } catch (err) {
    return jsonError(err, 'sites_post');
  }
}
