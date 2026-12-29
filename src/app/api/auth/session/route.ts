import { NextResponse } from 'next/server';
import { getServerEnv, getIntegrationAvailability } from '@/lib/config/env';
import {
  createFirebaseSessionCookie,
  revokeFirebaseRefreshTokens,
  verifyFirebaseIdToken,
} from '@/lib/auth/firebase-admin';
import { authenticateRequest } from '@/lib/auth/session';
import { bootstrapProfile, getProfile } from '@/lib/db/repositories/profiles';
import { getUsageSummary } from '@/lib/db/repositories/usage';
import { CSRF_COOKIE_NAME, generateCsrfToken } from '@/lib/security/csrf';
import { jsonError, jsonOk, NO_STORE_HEADERS, readBoundedJson } from '@/lib/security/http';
import { parseOrThrow, sessionCreateSchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

function isSecureCookie(): boolean {
  const env = getServerEnv();
  return env.NODE_ENV === 'production' || env.APP_URL.startsWith('https://');
}

export async function GET(request: Request) {
  try {
    const authHeader = request.headers.get('authorization');
    const cookieHeader = request.headers.get('cookie') ?? '';
    const sessionCookieName = getServerEnv().SESSION_COOKIE_NAME;
    const hasSessionCookie = cookieHeader
      .split(';')
      .some((part) => part.trim().startsWith(`${sessionCookieName}=`));

    if (authHeader === null && !hasSessionCookie) {
      return jsonOk({
        authenticated: false,
        profile: null,
        usage: null,
        integrations: getIntegrationAvailability(),
      });
    }

    const auth = await authenticateRequest(request, { requireCsrfOnCookieMutation: false });
    const profile = await getProfile(auth.user.uid, { includeArchived: false });
    const usage = profile ? await getUsageSummary(auth.user.uid) : null;
    const integrations = getIntegrationAvailability();
    const csrfToken = generateCsrfToken();

    const response = jsonOk({
      authenticated: true,
      profile,
      usage,
      integrations,
      csrfToken,
    });
    response.cookies.set(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false, // readable by client JS for double-submit header
      sameSite: 'lax',
      secure: isSecureCookie(),
      path: '/',
      maxAge: getServerEnv().SESSION_COOKIE_MAX_AGE_SECONDS,
    });
    return response;
  } catch (err) {
    return jsonError(err, 'auth_session_get');
  }
}

export async function POST(request: Request) {
  try {
    const body = parseOrThrow(sessionCreateSchema, await readBoundedJson(request, 16 * 1024));
    const verified = await verifyFirebaseIdToken(body.idToken, true);
    const env = getServerEnv();
    const expiresInMs = env.SESSION_COOKIE_MAX_AGE_SECONDS * 1000;

    const sessionCookie = await createFirebaseSessionCookie(body.idToken, expiresInMs);
    const profile = await bootstrapProfile(verified.uid, {
      displayName: body.displayName ?? verified.name ?? verified.email?.split('@')[0] ?? 'SitePilot User',
      email: verified.email,
    });
    const csrfToken = generateCsrfToken();

    const response = NextResponse.json(
      { authenticated: true, profile, csrfToken },
      { status: 200, headers: NO_STORE_HEADERS }
    );

    response.cookies.set(env.SESSION_COOKIE_NAME, sessionCookie, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecureCookie(),
      path: '/',
      maxAge: env.SESSION_COOKIE_MAX_AGE_SECONDS,
    });
    response.cookies.set(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      sameSite: 'lax',
      secure: isSecureCookie(),
      path: '/',
      maxAge: env.SESSION_COOKIE_MAX_AGE_SECONDS,
    });

    return response;
  } catch (err) {
    return jsonError(err, 'auth_session_post');
  }
}

export async function DELETE(request: Request) {
  const env = getServerEnv();
  try {
    const auth = await authenticateRequest(request);
    await revokeFirebaseRefreshTokens(auth.user.uid);
  } catch {
    // Always clear cookies on logout even if session already expired
  }

  const response = jsonOk({ authenticated: false, signedOut: true });
  response.cookies.set(env.SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookie(),
    path: '/',
    maxAge: 0,
  });
  response.cookies.set(CSRF_COOKIE_NAME, '', {
    httpOnly: false,
    sameSite: 'lax',
    secure: isSecureCookie(),
    path: '/',
    maxAge: 0,
  });
  return response;
}
