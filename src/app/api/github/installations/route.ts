import { authenticateRequest } from '@/lib/auth/session';
import { listGitHubInstallations } from '@/lib/db/repositories/github';
import { getServerEnv } from '@/lib/config/env';
import { jsonError, jsonOk } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const installations = await listGitHubInstallations(auth.user.uid);
    const env = getServerEnv();
    return jsonOk({
      installations,
      appSlug: env.GITHUB_APP_SLUG ?? null,
      configured: Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY),
      oauthConfigured: Boolean(env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET),
    });
  } catch (err) {
    return jsonError(err, 'github_installations_get');
  }
}

/**
 * Direct unverified installation-ID binding is intentionally disabled (Finding 1).
 * Clients must initiate the verified GitHub App user-authorization OAuth flow
 * via POST /api/github/connect/start.
 */
export async function POST(request: Request) {
  try {
    await authenticateRequest(request);
    throw new AppError(
      405,
      'DIRECT_INSTALLATION_BIND_DISABLED',
      'Submitting an arbitrary installation ID is disabled for security. Start the verified GitHub OAuth flow via POST /api/github/connect/start.'
    );
  } catch (err) {
    return jsonError(err, 'github_installations_post_disabled');
  }
}
