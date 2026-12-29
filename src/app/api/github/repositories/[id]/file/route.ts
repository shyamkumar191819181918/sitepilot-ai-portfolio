import { authenticateRequest } from '@/lib/auth/session';
import { getGitHubRepositoryWithInstallation } from '@/lib/db/repositories/github';
import {
  getRepositoryFileContent,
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
    const filePath = new URL(request.url).searchParams.get('path');
    if (!filePath) {
      throw new AppError(400, 'MISSING_FILE_PATH', 'Query parameter "path" is required.');
    }
    const bundle = await getGitHubRepositoryWithInstallation(auth.user.uid, id);
    if (!bundle) throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Repository not found.');
    if (bundle.installation.status !== 'active') {
      throw new AppError(409, 'INSTALLATION_INACTIVE', 'GitHub App installation is disconnected.');
    }

    const { token } = await mintInstallationAccessToken(bundle.installation.installationId);
    const file = await getRepositoryFileContent(
      token,
      bundle.repository.fullName,
      filePath,
      bundle.repository.defaultBranch
    );
    return jsonOk({ file });
  } catch (err) {
    return jsonError(err, 'github_repo_file_get');
  }
}
