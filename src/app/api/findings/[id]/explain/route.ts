import { authenticateRequest } from '@/lib/auth/session';
import { listAIExplanations } from '@/lib/db/repositories/ai';
import { generateAndSaveFindingExplanation } from '@/lib/ai/service';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { explainFindingSchema, parseOrThrow } from '@/lib/validation/schemas';
import type { ExplanationMode } from '@/types/domain';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const modeParam = new URL(request.url).searchParams.get('mode');
    const mode: ExplanationMode | undefined =
      modeParam === 'simple' || modeParam === 'developer' ? modeParam : undefined;
    const explanations = await listAIExplanations(auth.user.uid, id, mode);
    return jsonOk({ explanations });
  } catch (err) {
    return jsonError(err, 'finding_explain_get');
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const body = parseOrThrow(explainFindingSchema, await readBoundedJson(request, 24 * 1024));
    const explanation = await generateAndSaveFindingExplanation(
      auth.user.uid,
      id,
      body.mode,
      body.codeContext
    );
    return jsonOk({ explanation }, 201);
  } catch (err) {
    return jsonError(err, 'finding_explain_post');
  }
}
