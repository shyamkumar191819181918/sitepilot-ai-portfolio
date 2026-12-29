import { authenticateRequest } from '@/lib/auth/session';
import { listGitHubRepositories } from '@/lib/db/repositories/github';
import { jsonError, jsonOk } from '@/lib/security/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const repositories = await listGitHubRepositories(auth.user.uid);
    return jsonOk({ repositories });
  } catch (err) {
    return jsonError(err, 'github_repos_get');
  }
}
