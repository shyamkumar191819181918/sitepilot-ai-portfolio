import crypto from 'node:crypto';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';

const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');
export const CSRF_COOKIE_NAME = 'sitepilot_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

function getCsrfSecret(): string {
  const env = getServerEnv();
  if (env.CSRF_SECRET && env.CSRF_SECRET.length >= 32) {
    return env.CSRF_SECRET;
  }
  if (env.NODE_ENV === 'production') {
    throw new AppError(500, 'CSRF_CONFIG_ERROR', 'CSRF protection secret is not configured.');
  }
  return EPHEMERAL_DEV_SECRET;
}

export function generateCsrfToken(): string {
  const nonce = crypto.randomBytes(24).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getCsrfSecret())
    .update(nonce)
    .digest('base64url');
  return `${nonce}.${sig}`;
}

export function verifyCsrfTokenSignature(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [nonce, sig] = parts as [string, string];
  if (!nonce || !sig) return false;

  const expected = crypto
    .createHmac('sha256', getCsrfSecret())
    .update(nonce)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

/**
 * Verifies CSRF token (double-submit cookie + HMAC signature) and same-origin
 * header check for cookie-authenticated state-changing requests.
 */
export function assertCsrfValid(
  request: Request,
  cookieToken: string | undefined
): void {
  const headerToken = request.headers.get(CSRF_HEADER_NAME)?.trim();

  if (!cookieToken || !headerToken) {
    throw new AppError(403, 'CSRF_MISSING', 'Missing CSRF protection token.');
  }

  const cookieBuf = Buffer.from(cookieToken);
  const headerBuf = Buffer.from(headerToken);
  if (
    cookieBuf.length !== headerBuf.length ||
    !crypto.timingSafeEqual(cookieBuf, headerBuf) ||
    !verifyCsrfTokenSignature(headerToken)
  ) {
    throw new AppError(403, 'CSRF_INVALID', 'Invalid CSRF protection token.');
  }

  // Defense-in-depth: validate Origin / Referer matches configured APP_URL when present
  const originHeader = request.headers.get('origin');
  if (originHeader) {
    try {
      const reqOrigin = new URL(originHeader).origin;
      const requestUrlOrigin = new URL(request.url).origin;
      const configuredOrigin = new URL(getServerEnv().APP_URL).origin;
      if (reqOrigin !== requestUrlOrigin && reqOrigin !== configuredOrigin) {
        throw new AppError(403, 'CSRF_ORIGIN_MISMATCH', 'Cross-origin request rejected.');
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(403, 'CSRF_ORIGIN_INVALID', 'Invalid Origin header.');
    }
  }
}
