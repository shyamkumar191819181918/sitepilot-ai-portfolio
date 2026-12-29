import { z } from 'zod';
import type { ComplexityLevel } from '@/types/domain';

export const simpleExplanationSchema = z.object({
  mode: z.literal('simple'),
  summary: z.string().min(10).max(1000),
  whyItMatters: z.string().min(10).max(1000),
  businessImpact: z.string().min(10).max(1000),
  severityPlain: z.string().min(5).max(500),
  evidenceSummary: z.string().min(5).max(1000),
  nextSteps: z.array(z.string().min(3).max(400)).min(1).max(8),
  priorityGuidance: z.string().min(5).max(500),
  confirmedFacts: z.array(z.string().min(3).max(400)).max(10),
  hypotheses: z.array(z.string().min(3).max(400)).max(10),
});

export const developerExplanationSchema = z.object({
  mode: z.literal('developer'),
  technicalDescription: z.string().min(10).max(1500),
  evidenceAnalysis: z.string().min(10).max(1500),
  potentialCauses: z.array(z.string().min(3).max(400)).min(1).max(8),
  browserBehavior: z.string().min(10).max(1000),
  suggestedImplementation: z.string().min(10).max(3000),
  codeContext: z.string().max(4000).nullable(),
  risks: z.array(z.string().min(3).max(400)).min(1).max(8),
  validationMethod: z.string().min(10).max(1000),
  confirmedFacts: z.array(z.string().min(3).max(400)).max(10),
  hypotheses: z.array(z.string().min(3).max(400)).max(10),
});

export const recommendationSchema = z.object({
  objective: z.string().min(5).max(500),
  proposedImprovement: z.string().min(10).max(2000),
  reason: z.string().min(10).max(1000),
  expectedBenefit: z.string().min(5).max(1000),
  complexity: z.enum(['low', 'medium', 'high']) as z.ZodType<ComplexityLevel>,
  risks: z.array(z.string().min(3).max(400)).min(1).max(8),
  implementationSteps: z.array(z.string().min(3).max(500)).min(1).max(10),
  validationStrategy: z.string().min(10).max(1000),
});

export const codeProposalAiSchema = z.object({
  title: z.string().min(5).max(200),
  explanation: z.string().min(10).max(2000),
  reasoning: z.string().min(10).max(2000),
  expectedBenefit: z.string().min(5).max(1000),
  risks: z.array(z.string().min(3).max(400)).min(1).max(8),
  validationPlan: z.string().min(10).max(1500),
  fileEdits: z
    .array(
      z.object({
        path: z.string().min(1).max(500),
        updatedContent: z.string().max(50000),
        summary: z.string().min(3).max(300),
      })
    )
    .min(1)
    .max(5),
});

export const SIMPLE_EXPLANATION_JSON_SCHEMA = {
  type: 'object',
  required: [
    'mode',
    'summary',
    'whyItMatters',
    'businessImpact',
    'severityPlain',
    'evidenceSummary',
    'nextSteps',
    'priorityGuidance',
    'confirmedFacts',
    'hypotheses',
  ],
  properties: {
    mode: { type: 'string', enum: ['simple'] },
    summary: { type: 'string' },
    whyItMatters: { type: 'string' },
    businessImpact: { type: 'string' },
    severityPlain: { type: 'string' },
    evidenceSummary: { type: 'string' },
    nextSteps: { type: 'array', items: { type: 'string' } },
    priorityGuidance: { type: 'string' },
    confirmedFacts: { type: 'array', items: { type: 'string' } },
    hypotheses: { type: 'array', items: { type: 'string' } },
  },
};

export const DEVELOPER_EXPLANATION_JSON_SCHEMA = {
  type: 'object',
  required: [
    'mode',
    'technicalDescription',
    'evidenceAnalysis',
    'potentialCauses',
    'browserBehavior',
    'suggestedImplementation',
    'codeContext',
    'risks',
    'validationMethod',
    'confirmedFacts',
    'hypotheses',
  ],
  properties: {
    mode: { type: 'string', enum: ['developer'] },
    technicalDescription: { type: 'string' },
    evidenceAnalysis: { type: 'string' },
    potentialCauses: { type: 'array', items: { type: 'string' } },
    browserBehavior: { type: 'string' },
    suggestedImplementation: { type: 'string' },
    codeContext: { type: ['string', 'null'] },
    risks: { type: 'array', items: { type: 'string' } },
    validationMethod: { type: 'string' },
    confirmedFacts: { type: 'array', items: { type: 'string' } },
    hypotheses: { type: 'array', items: { type: 'string' } },
  },
};

export const RECOMMENDATION_JSON_SCHEMA = {
  type: 'object',
  required: [
    'objective',
    'proposedImprovement',
    'reason',
    'expectedBenefit',
    'complexity',
    'risks',
    'implementationSteps',
    'validationStrategy',
  ],
  properties: {
    objective: { type: 'string' },
    proposedImprovement: { type: 'string' },
    reason: { type: 'string' },
    expectedBenefit: { type: 'string' },
    complexity: { type: 'string', enum: ['low', 'medium', 'high'] },
    risks: { type: 'array', items: { type: 'string' } },
    implementationSteps: { type: 'array', items: { type: 'string' } },
    validationStrategy: { type: 'string' },
  },
};

export const CODE_PROPOSAL_JSON_SCHEMA = {
  type: 'object',
  required: [
    'title',
    'explanation',
    'reasoning',
    'expectedBenefit',
    'risks',
    'validationPlan',
    'fileEdits',
  ],
  properties: {
    title: { type: 'string' },
    explanation: { type: 'string' },
    reasoning: { type: 'string' },
    expectedBenefit: { type: 'string' },
    risks: { type: 'array', items: { type: 'string' } },
    validationPlan: { type: 'string' },
    fileEdits: {
      type: 'array',
      items: {
        type: 'object',
        required: ['path', 'updatedContent', 'summary'],
        properties: {
          path: { type: 'string' },
          updatedContent: { type: 'string' },
          summary: { type: 'string' },
        },
      },
    },
  },
};
