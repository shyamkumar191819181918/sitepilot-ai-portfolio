import { authenticateRequest } from '@/lib/auth/session';
import { getGitHubRepositoryWithInstallation } from '@/lib/db/repositories/github';
import {
  getRepositoryFileTree,
  mintInstallationAccessToken,
} from '@/lib/github/app-client';
import { jsonError, jsonOk } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const bundle = await getGitHubRepositoryWithInstallation(auth.user.uid, id);
    if (!bundle) throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Repository not found.');
    if (bundle.installation.status !== 'active') {
      throw new AppError(409, 'INSTALLATION_INACTIVE', 'GitHub App installation is disconnected.');
    }

    const { token } = await mintInstallationAccessToken(bundle.installation.installationId);
    const treeData = await getRepositoryFileTree(
      token,
      bundle.repository.fullName,
      bundle.repository.defaultBranch
    );
    return jsonOk({
      repository: bundle.repository,
      ...treeData,
    });
  } catch (err) {
    return jsonError(err, 'github_repo_tree_get');
  }
}
