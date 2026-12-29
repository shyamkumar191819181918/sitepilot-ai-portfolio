import type {
  AIExplanationRecord,
  AIRecommendationRecord,
  ExplanationMode,
} from '@/types/domain';
import { getFindingById } from '@/lib/db/repositories/scans';
import { consumeAiQuota } from '@/lib/db/repositories/usage';
import {
  saveAIExplanation,
  saveAIRecommendation,
} from '@/lib/db/repositories/ai';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';
import {
  AI_SYSTEM_INSTRUCTION,
  buildExplanationPrompt,
  buildRecommendationPrompt,
} from './prompts';
import {
  DEVELOPER_EXPLANATION_JSON_SCHEMA,
  RECOMMENDATION_JSON_SCHEMA,
  SIMPLE_EXPLANATION_JSON_SCHEMA,
  developerExplanationSchema,
  recommendationSchema,
  simpleExplanationSchema,
} from './schemas';
import { generateStructuredJson } from './gemini-adapter';

export async function generateAndSaveFindingExplanation(
  uid: string,
  findingId: string,
  mode: ExplanationMode,
  codeContext?: string
): Promise<AIExplanationRecord> {
  const found = await getFindingById(uid, findingId);
  if (!found) {
    throw new AppError(404, 'FINDING_NOT_FOUND', 'Finding not found.');
  }

  // Reserve quota in shared PostgreSQL UsageRepository before external call
  await consumeAiQuota(uid, 1);

  const env = getServerEnv();
  const prompt = buildExplanationPrompt(
    found.finding,
    mode,
    codeContext,
    env.GEMINI_MAX_INPUT_CHARS
  );

  if (mode === 'simple') {
    const result = await generateStructuredJson({
      systemInstruction: AI_SYSTEM_INSTRUCTION,
      prompt,
      jsonSchema: SIMPLE_EXPLANATION_JSON_SCHEMA,
      zodSchema: simpleExplanationSchema,
    });
    return saveAIExplanation(uid, {
      findingId,
      mode: 'simple',
      structuredOutput: result.data,
      modelMetadata: { model: result.model, latencyMs: result.latencyMs, api: 'interactions' },
    });
  }

  const result = await generateStructuredJson({
    systemInstruction: AI_SYSTEM_INSTRUCTION,
    prompt,
    jsonSchema: DEVELOPER_EXPLANATION_JSON_SCHEMA,
    zodSchema: developerExplanationSchema,
  });
  return saveAIExplanation(uid, {
    findingId,
    mode: 'developer',
    structuredOutput: result.data,
    modelMetadata: { model: result.model, latencyMs: result.latencyMs, api: 'interactions' },
  });
}

export async function generateAndSaveFindingRecommendation(
  uid: string,
  findingId: string,
  codeContext?: string
): Promise<AIRecommendationRecord> {
  const found = await getFindingById(uid, findingId);
  if (!found) {
    throw new AppError(404, 'FINDING_NOT_FOUND', 'Finding not found.');
  }

  await consumeAiQuota(uid, 1);

  const env = getServerEnv();
  const prompt = buildRecommendationPrompt(
    found.finding,
    codeContext,
    env.GEMINI_MAX_INPUT_CHARS
  );

  const result = await generateStructuredJson({
    systemInstruction: AI_SYSTEM_INSTRUCTION,
    prompt,
    jsonSchema: RECOMMENDATION_JSON_SCHEMA,
    zodSchema: recommendationSchema,
  });

  const structured = {
    ...result.data,
    relatedFindingId: findingId,
  };

  return saveAIRecommendation(uid, {
    findingId,
    structuredRecommendation: structured,
    evidence: found.finding.evidenceJson,
    expectedImpact: result.data.expectedBenefit,
    complexity: result.data.complexity,
    validationPlan: result.data.validationStrategy,
    modelMetadata: { model: result.model, latencyMs: result.latencyMs, api: 'interactions' },
  });
}
