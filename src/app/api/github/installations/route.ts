import { authenticateRequest } from '@/lib/auth/session';
import {
  listGitHubInstallations,
  upsertGitHubInstallation,
  upsertGitHubRepositories,
} from '@/lib/db/repositories/github';
import {
  getInstallationInfo,
  listInstallationRepositories,
  mintInstallationAccessToken,
} from '@/lib/github/app-client';
import { getServerEnv } from '@/lib/config/env';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { githubConnectSchema, parseOrThrow } from '@/lib/validation/schemas';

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
    });
  } catch (err) {
    return jsonError(err, 'github_installations_get');
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const body = parseOrThrow(githubConnectSchema, await readBoundedJson(request, 8 * 1024));

    // Verify installation server-side with GitHub App JWT & fetch repos using short-lived token
    const info = await getInstallationInfo(body.installationId);
    const { token } = await mintInstallationAccessToken(body.installationId);
    const repos = await listInstallationRepositories(token);

    const installation = await upsertGitHubInstallation(auth.user.uid, {
      installationId: info.id,
      accountLogin: info.account.login,
      accountType: info.account.type,
      permissionsJson: info.permissions,
    });

    const savedRepos = await upsertGitHubRepositories(
      auth.user.uid,
      installation.id,
      repos.map((r) => ({
        githubRepoId: r.id,
        fullName: r.full_name,
        defaultBranch: r.default_branch,
        isPrivate: r.private,
        metadataJson: { description: r.description, language: r.language },
      }))
    );

    return jsonOk({ installation, repositories: savedRepos }, 201);
  } catch (err) {
    return jsonError(err, 'github_installations_post');
  }
}
