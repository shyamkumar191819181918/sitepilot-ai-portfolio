import { authenticateRequest } from '@/lib/auth/session';
import {
  assertInstallationStatusActive,
  getGitHubRepositoryWithInstallation,
} from '@/lib/db/repositories/github';
import {
  assertGitHubReadPermission,
  getRepositoryFileContent,
  mintInstallationAccessToken,
} from '@/lib/github/app-client';
import { normalizeAndValidateRepoPath } from '@/lib/github/path-guard';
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
    const rawPath = new URL(request.url).searchParams.get('path');
    if (!rawPath) {
      throw new AppError(400, 'MISSING_FILE_PATH', 'Query parameter "path" is required.');
    }
    const cleanPath = normalizeAndValidateRepoPath(rawPath);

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

    const file = await getRepositoryFileContent(
      token,
      bundle.repository.fullName,
      cleanPath,
      bundle.repository.defaultBranch
    );
    return jsonOk({ file });
  } catch (err) {
    return jsonError(err, 'github_repo_file_get');
  }
}
