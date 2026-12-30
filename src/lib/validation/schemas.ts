import { z } from 'zod';
import { AppError } from '@/lib/utils/errors';

export const uuidSchema = z.string().uuid('Invalid UUID identifier.');

export const fullCommitShaSchema = z
  .string()
  .trim()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i, 'Commit SHA must be a full 40- or 64-character hexadecimal string.');

export const firebaseUidSchema = z
  .string()
  .trim()
  .min(1, 'UID cannot be empty.')
  .max(128, 'UID is too long.')
  .regex(/^[A-Za-z0-9._:@-]+$/, 'UID contains invalid characters.');

export const sessionCreateSchema = z
  .object({
    idToken: z.string().min(20).max(8192),
    displayName: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export const profileUpdateSchema = z
  .object({
    displayName: z.string().trim().min(1).max(120),
  })
  .strict();

export const createSiteSchema = z
  .object({
    name: z.string().trim().min(1, 'Site name is required.').max(120),
    url: z.string().trim().min(8, 'Site URL is required.').max(2048),
  })
  .strict();

export const updateSiteSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    url: z.string().trim().min(8).max(2048).optional(),
  })
  .strict()
  .refine((data) => data.name !== undefined || data.url !== undefined, {
    message: 'At least one field (name or url) must be provided.',
  });

export const createScanSchema = z
  .object({
    siteId: uuidSchema,
    url: z.string().trim().min(8).max(2048),
    device: z.enum(['mobile', 'desktop', 'both']),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

export const rescanSchema = z
  .object({
    device: z.enum(['mobile', 'desktop', 'both']).optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

export const explainFindingSchema = z
  .object({
    mode: z.enum(['simple', 'developer']),
    codeContext: z.string().max(12000).optional(),
  })
  .strict();

export const recommendFindingSchema = z
  .object({
    codeContext: z.string().max(12000).optional(),
  })
  .strict();

export const createFixProposalSchema = z
  .object({
    recommendationId: uuidSchema.optional(),
    repositoryId: uuidSchema.optional(),
    title: z.string().trim().min(3).max(240).optional(),
    problem: z.string().trim().min(3).max(4000).optional(),
    proposedChange: z.string().trim().min(3).max(12000).optional(),
    expectedBenefit: z.string().trim().min(3).max(2000).optional(),
    relevantContext: z.string().max(16000).optional(),
    risks: z.string().trim().min(1).max(2000).optional(),
    validationPlan: z.string().trim().min(3).max(2000).optional(),
    targetFiles: z.array(z.string().min(1).max(500)).max(20).optional(),
    unifiedDiff: z.string().max(64000).optional(),
    submitForApproval: z.boolean().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.unifiedDiff !== undefined && data.unifiedDiff.trim().length > 0) {
      if (!data.repositoryId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['repositoryId'],
          message: 'repositoryId is required when unifiedDiff is provided.',
        });
      }
      if (!data.targetFiles || data.targetFiles.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['targetFiles'],
          message: 'At least one target file is required when unifiedDiff is provided.',
        });
      }
    }
  });

export const reviewDecisionSchema = z
  .object({
    comments: z.string().trim().max(2000).optional(),
    expectedContentHash: z.string().length(64).optional(),
  })
  .strict();

export const githubConnectStartSchema = z
  .object({
    purpose: z.enum(['install_connect', 'reconnect']).default('install_connect'),
    expectedInstallationId: z.number().int().positive().optional(),
  })
  .strict();

export const githubSelectRepoSchema = z
  .object({
    repositoryId: uuidSchema,
    siteId: uuidSchema.nullable().optional(),
    isSelected: z.boolean(),
  })
  .strict();

export const githubCodeProposalSchema = z
  .object({
    findingId: uuidSchema,
    repositoryId: uuidSchema,
    targetPaths: z.array(z.string().min(1).max(500)).min(1).max(5),
    instructions: z.string().trim().max(2000).optional(),
  })
  .strict();

// Note: Client cannot supply expectedBaseCommitSha — DB-recorded approved SHA is authoritative.
export const githubExecuteProposalSchema = z
  .object({
    repositoryId: uuidSchema,
    prTitle: z.string().trim().min(3).max(200).optional(),
  })
  .strict();

export function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request validation failed.', {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return result.data;
}
