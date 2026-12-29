import { authenticateRequest } from '@/lib/auth/session';
import { revokeFirebaseRefreshTokens } from '@/lib/auth/firebase-admin';
import { archiveProfile } from '@/lib/db/repositories/profiles';
import { getServerEnv } from '@/lib/config/env';
import { CSRF_COOKIE_NAME } from '@/lib/security/csrf';
import { jsonError, jsonOk } from '@/lib/security/http';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const profile = await archiveProfile(auth.user.uid);
    await revokeFirebaseRefreshTokens(auth.user.uid);

    const env = getServerEnv();
    const secure = env.NODE_ENV === 'production' || env.APP_URL.startsWith('https://');
    const response = jsonOk({ profile, archived: true });
    response.cookies.set(env.SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/',
      maxAge: 0,
    });
    response.cookies.set(CSRF_COOKIE_NAME, '', {
      httpOnly: false,
      sameSite: 'lax',
      secure,
      path: '/',
      maxAge: 0,
    });
    return response;
  } catch (err) {
    return jsonError(err, 'profile_archive');
  }
}
