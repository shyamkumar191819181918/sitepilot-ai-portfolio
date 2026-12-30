import { authenticateRequest } from '@/lib/auth/session';
import { getServerEnv } from '@/lib/config/env';
import { createGitHubOAuthState } from '@/lib/db/repositories/github';
import { buildGitHubOAuthAuthorizeUrl } from '@/lib/github/app-client';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { githubConnectStartSchema, parseOrThrow } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

/**
 * Initiates a verified GitHub App user-authorization OAuth flow (Finding 1).
 * Stores a SHA-256 hash of a 256-bit random one-time state bound to the authenticated
 * SitePilot UID with a 10-minute expiration.
 */
export async function POST(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const env = getServerEnv();
    if (
      !env.GITHUB_APP_ID ||
      !env.GITHUB_APP_PRIVATE_KEY ||
      !env.GITHUB_APP_CLIENT_ID ||
      !env.GITHUB_APP_CLIENT_SECRET
    ) {
      throw new AppError(
        503,
        'GITHUB_OAUTH_NOT_CONFIGURED',
        'GitHub App OAuth credentials (client ID/secret, app ID, private key) are not configured on this server.'
      );
    }

    let rawBody: unknown = {};
    try {
      rawBody = await readBoundedJson(request, 4 * 1024);
    } catch (err) {
      if (!(err instanceof AppError && err.code === 'EMPTY_BODY')) throw err;
    }

    const body = parseOrThrow(githubConnectStartSchema, rawBody);
    const { state, expiresAt } = await createGitHubOAuthState(auth.user.uid, {
      purpose: body.purpose,
      expectedInstallationId: body.expectedInstallationId ?? null,
      ttlSeconds: 600,
    });

    const redirectUri = `${env.APP_URL.replace(/\/$/, '')}/api/github/callback`;
    const authorizeUrl = buildGitHubOAuthAuthorizeUrl({ state, redirectUri });
    const installUrl = env.GITHUB_APP_SLUG
      ? `https://github.com/apps/${encodeURIComponent(env.GITHUB_APP_SLUG)}/installations/new`
      : null;

    return jsonOk({
      authorizeUrl,
      installUrl,
      expiresAt,
      redirectUri,
    });
  } catch (err) {
    return jsonError(err, 'github_connect_start_post');
  }
}
