import { authenticateRequest } from '@/lib/auth/session';
import {
  assertInstallationStatusActive,
  getGitHubRepositoryWithInstallation,
} from '@/lib/db/repositories/github';
import {
  assertGitHubReadPermission,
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
    if (bundle.repository.removedAt !== null) {
      throw new AppError(409, 'REPOSITORY_REMOVED', 'This repository is no longer accessible through the GitHub installation.');
    }
    assertInstallationStatusActive(bundle.installation.status);

    const { token, permissions } = await mintInstallationAccessToken(
      bundle.installation.installationId
    );
    assertGitHubReadPermission(permissions);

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
