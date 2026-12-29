import { authenticateRequest } from '@/lib/auth/session';
import { getProfile, updateProfileDisplayName } from '@/lib/db/repositories/profiles';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { parseOrThrow, profileUpdateSchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const profile = await getProfile(auth.user.uid);
    return jsonOk({ profile });
  } catch (err) {
    return jsonError(err, 'profile_get');
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const body = parseOrThrow(profileUpdateSchema, await readBoundedJson(request, 8 * 1024));
    const profile = await updateProfileDisplayName(auth.user.uid, body.displayName);
    return jsonOk({ profile });
  } catch (err) {
    return jsonError(err, 'profile_patch');
  }
}
