import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth/session';
import { getServerEnv } from '@/lib/config/env';
import {
  consumeGitHubOAuthStateAtomic,
  upsertGitHubInstallation,
  upsertGitHubRepositories,
} from '@/lib/db/repositories/github';
import {
  exchangeGitHubOAuthCode,
  getAuthenticatedGitHubUser,
  getInstallationInfo,
  getUserOrgMembershipRole,
  listInstallationRepositories,
  listUserAccessibleInstallations,
  mintInstallationAccessToken,
  type GitHubInstallationSummary,
} from '@/lib/github/app-client';
import { AppError } from '@/lib/utils/errors';
import { logger } from '@/lib/utils/logger';

export const dynamic = 'force-dynamic';

function redirectToGitHub(appUrl: string, params: Record<string, string>): NextResponse {
  const target = new URL('/github', appUrl);
  for (const [k, v] of Object.entries(params)) {
    target.searchParams.set(k, v);
  }
  const res = NextResponse.redirect(target, 302);
  res.headers.set('Cache-Control', 'no-store, max-age=0');
  return res;
}

/**
 * Verifies a GitHub App user-authorization OAuth callback (Finding 1).
 *
 * Security invariants:
 * - Requires an active authenticated SitePilot session matching the state's owner_uid
 * - Atomically consumes a single-use, expiring, SHA-256-hashed state token (replay-safe)
 * - Uses the GitHub user OAuth token strictly in-memory for identity & authorization checks,
 *   never storing, logging, or exposing it to the browser
 * - Verifies GET /user, paginated GET /user/installations, exact app_id, non-suspended status
 * - Organization policy: requires active organization `admin` role via GET /user/memberships/orgs/{org}
 * - Pending organization install requests (`setup_action=request`) are NEVER bound
 */
export async function GET(request: Request) {
  const env = getServerEnv();
  const appUrl = env.APP_URL.replace(/\/$/, '');
  const reqUrl = new URL(request.url);

  // 1. Require authenticated SitePilot user session
  let uid: string;
  try {
    const auth = await authenticateRequest(request);
    uid = auth.user.uid;
  } catch {
    return NextResponse.redirect(new URL('/auth/login?next=/github', appUrl), 302);
  }

  // 2. Handle explicit authorization denial or pending org installation request
  const oauthError = reqUrl.searchParams.get('error');
  if (oauthError) {
    return redirectToGitHub(appUrl, { error: 'oauth_denied' });
  }

  const setupAction = reqUrl.searchParams.get('setup_action');
  if (setupAction === 'request') {
    // Organization installation was only requested and awaits org-owner approval.
    // Never bind it to the requester until it is actually installed and re-verified.
    return redirectToGitHub(appUrl, { notice: 'org_install_pending' });
  }

  const code = reqUrl.searchParams.get('code')?.trim() ?? '';
  const state = reqUrl.searchParams.get('state')?.trim() ?? '';
  const rawInstallId = reqUrl.searchParams.get('installation_id');
  const queryInstallId =
    rawInstallId && /^\d+$/.test(rawInstallId) && Number(rawInstallId) > 0
      ? Number(rawInstallId)
      : null;

  if (!code || !state) {
    return redirectToGitHub(appUrl, { error: 'oauth_missing_params' });
  }

  const expectedAppId = Number(env.GITHUB_APP_ID);
  if (!Number.isInteger(expectedAppId) || expectedAppId <= 0) {
    return redirectToGitHub(appUrl, { error: 'github_not_configured' });
  }

  try {
    // 3. Atomically consume single-use state bound to this authenticated SitePilot UID
    const consumedState = await consumeGitHubOAuthStateAtomic(uid, state);

    // 4. Exchange OAuth code for ephemeral in-memory user access token (never persisted/logged)
    const redirectUri = `${appUrl}/api/github/callback`;
    const userAccessToken = await exchangeGitHubOAuthCode({ code, redirectUri });

    // 5. Verify GitHub user identity & paginated accessible installations
    const ghUser = await getAuthenticatedGitHubUser(userAccessToken);
    const accessible = await listUserAccessibleInstallations(userAccessToken);

    const targetInstallId = consumedState.expectedInstallationId ?? queryInstallId;
    const candidates: GitHubInstallationSummary[] = accessible.filter((inst) => {
      if (inst.app_id !== expectedAppId) return false;
      if (targetInstallId !== null && inst.id !== targetInstallId) return false;
      return true;
    });

    if (candidates.length === 0) {
      return redirectToGitHub(appUrl, {
        error: targetInstallId ? 'installation_not_authorized' : 'no_accessible_installations',
      });
    }

    let connectedCount = 0;
    let skippedSuspended = 0;
    let skippedOrgNonAdmin = 0;
    let skippedConflict = 0;

    for (const candidate of candidates) {
      // Server-side verification via App JWT
      const verifiedInfo = await getInstallationInfo(candidate.id);
      if (verifiedInfo.app_id !== expectedAppId) {
        continue;
      }
      if (verifiedInfo.account.id !== candidate.account.id) {
        continue;
      }
      if (verifiedInfo.suspended_at !== null) {
        skippedSuspended += 1;
        continue;
      }

      // Conservative organization policy: require active org `admin` membership
      if (verifiedInfo.account.type === 'Organization') {
        try {
          const membership = await getUserOrgMembershipRole(
            userAccessToken,
            verifiedInfo.account.login
          );
          if (membership.state !== 'active' || membership.role !== 'admin') {
            skippedOrgNonAdmin += 1;
            continue;
          }
        } catch {
          skippedOrgNonAdmin += 1;
          continue;
        }
      }

      try {
        const savedInstall = await upsertGitHubInstallation(uid, {
          installationId: verifiedInfo.id,
          accountId: verifiedInfo.account.id,
          accountLogin: verifiedInfo.account.login,
          accountType: verifiedInfo.account.type,
          verifiedGitHubUserId: ghUser.id,
          appId: verifiedInfo.app_id,
          permissionsJson: verifiedInfo.permissions,
          metadataJson: {
            verifiedGitHubLogin: ghUser.login,
            verifiedAt: new Date().toISOString(),
            setupAction: setupAction ?? 'oauth',
          },
        });

        const { token: installToken } = await mintInstallationAccessToken(verifiedInfo.id);
        const repos = await listInstallationRepositories(installToken);
        await upsertGitHubRepositories(
          uid,
          savedInstall.id,
          repos.map((r) => ({
            githubRepoId: r.id,
            fullName: r.full_name,
            defaultBranch: r.default_branch,
            isPrivate: r.private,
            metadataJson: { description: r.description, language: r.language },
          })),
          { reconcileRemoved: true }
        );
        connectedCount += 1;
      } catch (err) {
        if (err instanceof AppError && err.code === 'INSTALLATION_SUSPENDED') {
          skippedSuspended += 1;
          continue;
        }
        if (err instanceof AppError && err.code === 'INSTALLATION_ALREADY_CLAIMED') {
          skippedConflict += 1;
          continue;
        }
        throw err;
      }
    }

    if (connectedCount === 0) {
      if (skippedOrgNonAdmin > 0) {
        return redirectToGitHub(appUrl, { error: 'org_admin_required' });
      }
      if (skippedSuspended > 0) {
        return redirectToGitHub(appUrl, { error: 'installation_suspended' });
      }
      if (skippedConflict > 0) {
        return redirectToGitHub(appUrl, { error: 'installation_already_claimed' });
      }
      return redirectToGitHub(appUrl, { error: 'no_eligible_installations' });
    }

    logger.info('github_oauth_connected', {
      connectedCount,
      skippedSuspended,
      skippedOrgNonAdmin,
      skippedConflict,
    });

    return redirectToGitHub(appUrl, {
      notice: 'connected',
      count: String(connectedCount),
    });
  } catch (err) {
    logger.warn('github_oauth_callback_failed', {
      code: err instanceof AppError ? err.code : 'UNKNOWN',
    });
    const codeParam =
      err instanceof AppError && err.code === 'INVALID_OR_EXPIRED_OAUTH_STATE'
        ? 'oauth_invalid_state'
        : 'oauth_failed';
    return redirectToGitHub(appUrl, { error: codeParam });
  }
}
