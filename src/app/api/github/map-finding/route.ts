import { z } from 'zod';
import { authenticateRequest } from '@/lib/auth/session';
import { getFindingById } from '@/lib/db/repositories/scans';
import {
  assertInstallationStatusActive,
  getGitHubRepositoryWithInstallation,
} from '@/lib/db/repositories/github';
import {
  assertGitHubReadPermission,
  getRepositoryFileTree,
  mintInstallationAccessToken,
} from '@/lib/github/app-client';
import { mapFindingToCandidateFiles } from '@/lib/github/mapping';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { parseOrThrow, uuidSchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

const mapSchema = z
  .object({
    findingId: uuidSchema,
    repositoryId: uuidSchema,
  })
  .strict();

export async function POST(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const body = parseOrThrow(mapSchema, await readBoundedJson(request, 8 * 1024));

    const found = await getFindingById(auth.user.uid, body.findingId);
    if (!found) throw new AppError(404, 'FINDING_NOT_FOUND', 'Finding not found.');

    const bundle = await getGitHubRepositoryWithInstallation(auth.user.uid, body.repositoryId);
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

    const mapping = mapFindingToCandidateFiles(
      found.finding,
      treeData.tree.map((entry) => entry.path)
    );

    return jsonOk({
      commitSha: treeData.commitSha,
      repository: bundle.repository,
      ...mapping,
    });
  } catch (err) {
    return jsonError(err, 'github_map_finding');
  }
}
