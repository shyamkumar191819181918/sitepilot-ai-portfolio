import { authenticateRequest } from '@/lib/auth/session';
import { disconnectGitHubInstallation } from '@/lib/db/repositories/github';
import { jsonError, jsonOk } from '@/lib/security/http';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const installation = await disconnectGitHubInstallation(auth.user.uid, id);
    return jsonOk({ installation, disconnected: true });
  } catch (err) {
    return jsonError(err, 'github_installation_disconnect');
  }
}
