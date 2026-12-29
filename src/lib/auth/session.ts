import {
  verifyFirebaseIdToken,
  verifyFirebaseSessionCookie,
  type VerifiedIdentity,
} from './firebase-admin';
import { getServerEnv } from '@/lib/config/env';
import { assertCsrfValid, CSRF_COOKIE_NAME } from '@/lib/security/csrf';
import { parseCookies } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';

export interface AuthenticatedRequest {
  user: VerifiedIdentity;
  authMethod: 'bearer' | 'cookie';
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Authenticates an API request using either Authorization: Bearer <idToken>
 * or the HttpOnly Firebase session cookie.
 *
 * Security invariants:
 * 1. If an Authorization header is present and malformed or invalid, NEVER
 *    fall through to cookie authentication.
 * 2. Cookie-authenticated state-changing requests MUST pass CSRF validation.
 * 3. Client-supplied UIDs in request bodies or headers are never trusted.
 */
export async function authenticateRequest(
  request: Request,
  options: { requireCsrfOnCookieMutation?: boolean } = {}
): Promise<AuthenticatedRequest> {
  const requireCsrf = options.requireCsrfOnCookieMutation ?? true;
  const authHeader = request.headers.get('authorization');

  if (authHeader !== null) {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (!match || !match[1]) {
      throw new AppError(
        401,
        'MALFORMED_AUTH_HEADER',
        'Authorization header must use the format: Bearer <token>.'
      );
    }
    const token = match[1];
    if (token.length < 20 || token.length > 8192) {
      throw new AppError(401, 'INVALID_BEARER_TOKEN', 'Bearer token format is invalid.');
    }
    const user = await verifyFirebaseIdToken(token, true);
    return { user, authMethod: 'bearer' };
  }

  const env = getServerEnv();
  const cookies = parseCookies(request.headers.get('cookie'));
  const sessionCookie = cookies[env.SESSION_COOKIE_NAME];

  if (!sessionCookie) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  if (requireCsrf && MUTATION_METHODS.has(request.method.toUpperCase())) {
    assertCsrfValid(request, cookies[CSRF_COOKIE_NAME]);
  }

  const user = await verifyFirebaseSessionCookie(sessionCookie, true);
  return { user, authMethod: 'cookie' };
}
