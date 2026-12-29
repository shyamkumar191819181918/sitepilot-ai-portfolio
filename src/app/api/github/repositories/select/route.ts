import { authenticateRequest } from '@/lib/auth/session';
import { selectGitHubRepository } from '@/lib/db/repositories/github';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { githubSelectRepoSchema, parseOrThrow } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const body = parseOrThrow(githubSelectRepoSchema, await readBoundedJson(request, 8 * 1024));
    const repository = await selectGitHubRepository(auth.user.uid, body);
    return jsonOk({ repository });
  } catch (err) {
    return jsonError(err, 'github_repo_select');
  }
}
