import { authenticateRequest } from '@/lib/auth/session';
import { listAIRecommendations } from '@/lib/db/repositories/ai';
import { generateAndSaveFindingRecommendation } from '@/lib/ai/service';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { parseOrThrow, recommendFindingSchema } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const recommendations = await listAIRecommendations(auth.user.uid, id);
    return jsonOk({ recommendations });
  } catch (err) {
    return jsonError(err, 'finding_recommendations_get');
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    let rawBody: unknown = {};
    try {
      rawBody = await readBoundedJson(request, 24 * 1024);
    } catch (err) {
      if (!(err instanceof AppError && err.code === 'EMPTY_BODY')) throw err;
    }
    const body = parseOrThrow(recommendFindingSchema, rawBody);
    const recommendation = await generateAndSaveFindingRecommendation(
      auth.user.uid,
      id,
      body.codeContext
    );
    return jsonOk({ recommendation }, 201);
  } catch (err) {
    return jsonError(err, 'finding_recommendations_post');
  }
}
