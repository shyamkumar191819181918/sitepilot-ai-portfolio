import type { PoolClient } from 'pg';
import type {
  AIExplanationRecord,
  AIRecommendationRecord,
  ComplexityLevel,
  ExplanationMode,
  StructuredExplanation,
  StructuredRecommendation,
} from '@/types/domain';
import {
  assertActiveProfile,
  assertValidUuid,
  withVerifiedUserTransaction,
} from '@/lib/db/guards';
import { AppError } from '@/lib/utils/errors';

interface ExplanationRow {
  id: string;
  owner_uid: string;
  finding_id: string;
  mode: ExplanationMode;
  artifact_type: 'explanation' | 'summary';
  structured_output: StructuredExplanation;
  model_metadata: Record<string, unknown>;
  created_at: Date;
}

interface RecommendationRow {
  id: string;
  owner_uid: string;
  finding_id: string;
  structured_recommendation: StructuredRecommendation;
  evidence: Record<string, unknown>;
  expected_impact: string;
  complexity: ComplexityLevel;
  validation_plan: string;
  model_metadata: Record<string, unknown>;
  created_at: Date;
}

function mapExplanationRow(row: ExplanationRow): AIExplanationRecord {
  return {
    id: row.id,
    ownerUid: row.owner_uid,
    findingId: row.finding_id,
    mode: row.mode,
    artifactType: row.artifact_type,
    structuredOutput: row.structured_output,
    modelMetadata: row.model_metadata ?? {},
    createdAt: row.created_at.toISOString(),
  };
}

function mapRecommendationRow(row: RecommendationRow): AIRecommendationRecord {
  return {
    id: row.id,
    ownerUid: row.owner_uid,
    findingId: row.finding_id,
    structuredRecommendation: row.structured_recommendation,
    evidence: row.evidence ?? {},
    expectedImpact: row.expected_impact,
    complexity: row.complexity,
    validationPlan: row.validation_plan,
    modelMetadata: row.model_metadata ?? {},
    createdAt: row.created_at.toISOString(),
  };
}

export async function saveAIExplanation(
  uid: string,
  input: {
    findingId: string;
    mode: ExplanationMode;
    artifactType?: 'explanation' | 'summary';
    structuredOutput: StructuredExplanation;
    modelMetadata: Record<string, unknown>;
  },
  client?: PoolClient
): Promise<AIExplanationRecord> {
  const validFindingId = assertValidUuid(input.findingId, 'findingId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      const check = await tx.query<{ id: string }>(
        `SELECT id FROM findings WHERE id = $1 AND owner_uid = $2`,
        [validFindingId, verifiedUid]
      );
      if (!check.rows[0]) {
        throw new AppError(404, 'FINDING_NOT_FOUND', 'Finding not found.');
      }

      const res = await tx.query<ExplanationRow>(
        `INSERT INTO ai_explanations (
           owner_uid, finding_id, mode, artifact_type, structured_output, model_metadata
         )
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
         RETURNING *`,
        [
          verifiedUid,
          validFindingId,
          input.mode,
          input.artifactType ?? 'explanation',
          JSON.stringify(input.structuredOutput),
          JSON.stringify(input.modelMetadata),
        ]
      );
      return mapExplanationRow(res.rows[0]!);
    },
    { client }
  );
}

export async function listAIExplanations(
  uid: string,
  findingId: string,
  mode?: ExplanationMode,
  client?: PoolClient
): Promise<AIExplanationRecord[]> {
  const validFindingId = assertValidUuid(findingId, 'findingId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const res = mode
        ? await tx.query<ExplanationRow>(
            `SELECT * FROM ai_explanations
             WHERE finding_id = $1 AND owner_uid = $2 AND mode = $3
             ORDER BY created_at DESC`,
            [validFindingId, verifiedUid, mode]
          )
        : await tx.query<ExplanationRow>(
            `SELECT * FROM ai_explanations
             WHERE finding_id = $1 AND owner_uid = $2
             ORDER BY created_at DESC`,
            [validFindingId, verifiedUid]
          );

      return res.rows.map(mapExplanationRow);
    },
    { client }
  );
}

export async function saveAIRecommendation(
  uid: string,
  input: {
    findingId: string;
    structuredRecommendation: StructuredRecommendation;
    evidence: Record<string, unknown>;
    expectedImpact: string;
    complexity: ComplexityLevel;
    validationPlan: string;
    modelMetadata: Record<string, unknown>;
  },
  client?: PoolClient
): Promise<AIRecommendationRecord> {
  const validFindingId = assertValidUuid(input.findingId, 'findingId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      const check = await tx.query<{ id: string }>(
        `SELECT id FROM findings WHERE id = $1 AND owner_uid = $2`,
        [validFindingId, verifiedUid]
      );
      if (!check.rows[0]) {
        throw new AppError(404, 'FINDING_NOT_FOUND', 'Finding not found.');
      }

      const res = await tx.query<RecommendationRow>(
        `INSERT INTO ai_recommendations (
           owner_uid, finding_id, structured_recommendation, evidence,
           expected_impact, complexity, validation_plan, model_metadata
         )
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7, $8::jsonb)
         RETURNING *`,
        [
          verifiedUid,
          validFindingId,
          JSON.stringify(input.structuredRecommendation),
          JSON.stringify(input.evidence ?? {}),
          input.expectedImpact.slice(0, 1000),
          input.complexity,
          input.validationPlan.slice(0, 2000),
          JSON.stringify(input.modelMetadata),
        ]
      );
      return mapRecommendationRow(res.rows[0]!);
    },
    { client }
  );
}

export async function listAIRecommendations(
  uid: string,
  findingId: string,
  client?: PoolClient
): Promise<AIRecommendationRecord[]> {
  const validFindingId = assertValidUuid(findingId, 'findingId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const res = await tx.query<RecommendationRow>(
        `SELECT * FROM ai_recommendations
         WHERE finding_id = $1 AND owner_uid = $2
         ORDER BY created_at DESC`,
        [validFindingId, verifiedUid]
      );
      return res.rows.map(mapRecommendationRow);
    },
    { client }
  );
}
