import { createTwoFilesPatch } from 'diff';
import { authenticateRequest } from '@/lib/auth/session';
import { getFindingById } from '@/lib/db/repositories/scans';
import {
  assertInstallationStatusActive,
  getGitHubRepositoryWithInstallation,
} from '@/lib/db/repositories/github';
import { consumeAiQuota } from '@/lib/db/repositories/usage';
import { createFixProposal } from '@/lib/db/repositories/fixes';
import {
  assertGitHubReadPermission,
  assertGitHubWritePermissions,
  getBranchHeadSha,
  getRepositoryFileContent,
  mintInstallationAccessToken,
} from '@/lib/github/app-client';
import {
  normalizeAndValidateRepoPath,
  validateTargetFileList,
} from '@/lib/github/path-guard';
import { AI_SYSTEM_INSTRUCTION, buildCodeProposalPrompt } from '@/lib/ai/prompts';
import { CODE_PROPOSAL_JSON_SCHEMA, codeProposalAiSchema } from '@/lib/ai/schemas';
import { generateStructuredJson } from '@/lib/ai/gemini-adapter';
import { scanTextForSecrets } from '@/lib/security/secret-scan';
import { getServerEnv } from '@/lib/config/env';
import { jsonError, jsonOk, readBoundedJson } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { githubCodeProposalSchema, parseOrThrow } from '@/lib/validation/schemas';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    const body = parseOrThrow(
      githubCodeProposalSchema,
      await readBoundedJson(request, 16 * 1024)
    );

    // Finding A8: validate & deduplicate requested target paths strictly
    const validatedTargetPaths = validateTargetFileList(body.targetPaths, {
      requireNonEmpty: true,
      maxFiles: 5,
    });

    const found = await getFindingById(auth.user.uid, body.findingId);
    if (!found) throw new AppError(404, 'FINDING_NOT_FOUND', 'Finding not found.');

    const bundle = await getGitHubRepositoryWithInstallation(auth.user.uid, body.repositoryId);
    if (!bundle) throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Repository not found.');
    if (bundle.repository.removedAt !== null) {
      throw new AppError(
        409,
        'REPOSITORY_REMOVED',
        'This repository is no longer accessible through the GitHub installation.'
      );
    }
    assertInstallationStatusActive(bundle.installation.status);

    const { token, permissions } = await mintInstallationAccessToken(
      bundle.installation.installationId
    );
    assertGitHubReadPermission(permissions);
    assertGitHubWritePermissions(permissions);

    const baseCommitSha = await getBranchHeadSha(
      token,
      bundle.repository.fullName,
      bundle.repository.defaultBranch
    );

    const originalFiles = await Promise.all(
      validatedTargetPaths.map((filePath) =>
        getRepositoryFileContent(
          token,
          bundle.repository.fullName,
          filePath,
          baseCommitSha
        )
      )
    );

    // Reserve AI quota in shared PostgreSQL UsageRepository
    await consumeAiQuota(auth.user.uid, 1);

    const prompt = buildCodeProposalPrompt(
      found.finding,
      originalFiles.map((f) => ({ path: f.path, content: f.content })),
      body.instructions,
      getServerEnv().GEMINI_MAX_INPUT_CHARS
    );

    const aiRes = await generateStructuredJson({
      systemInstruction: AI_SYSTEM_INSTRUCTION,
      prompt,
      jsonSchema: CODE_PROPOSAL_JSON_SCHEMA,
      zodSchema: codeProposalAiSchema,
    });

    const originalMap = new Map(originalFiles.map((f) => [f.path, f.content]));
    const allowedPaths = new Set(originalFiles.map((f) => f.path));

    const patches: string[] = [];
    const editedPaths: string[] = [];
    const seenEditPaths = new Set<string>();

    for (const edit of aiRes.data.fileEdits) {
      const cleanEditPath = normalizeAndValidateRepoPath(edit.path);
      if (!allowedPaths.has(cleanEditPath)) {
        throw new AppError(
          502,
          'AI_UNAUTHORIZED_FILE_EDIT',
          `AI proposed editing "${cleanEditPath}", which was not in the selected target files.`
        );
      }
      if (seenEditPaths.has(cleanEditPath)) {
        throw new AppError(
          502,
          'AI_DUPLICATE_FILE_EDIT',
          `AI returned duplicate edits for "${cleanEditPath}".`
        );
      }
      seenEditPaths.add(cleanEditPath);

      const before = originalMap.get(cleanEditPath) ?? '';
      const diffText = createTwoFilesPatch(
        `a/${cleanEditPath}`,
        `b/${cleanEditPath}`,
        before,
        edit.updatedContent,
        'base',
        'proposed'
      );
      patches.push(diffText);
      editedPaths.push(cleanEditPath);
    }

    if (editedPaths.length === 0) {
      throw new AppError(
        502,
        'AI_EMPTY_PROPOSAL',
        'AI did not return any file edits for the selected target files.'
      );
    }

    const unifiedDiff = patches.join('\n');
    const secretHits = scanTextForSecrets(unifiedDiff);
    if (secretHits.length > 0) {
      throw new AppError(
        422,
        'SECRET_DETECTED_IN_PROPOSAL',
        'Generated code proposal matched potential secret patterns and was blocked.'
      );
    }

    // Stored as PENDING_APPROVAL — AI output is NEVER treated as approval!
    const proposal = await createFixProposal(auth.user.uid, {
      findingId: body.findingId,
      repositoryId: bundle.repository.id,
      baseCommitSha,
      title: aiRes.data.title,
      problem: found.finding.description,
      proposedChange: `${aiRes.data.explanation}\n\nReasoning: ${aiRes.data.reasoning}`,
      expectedBenefit: aiRes.data.expectedBenefit,
      relevantContext: `Repository: ${bundle.repository.fullName} @ ${baseCommitSha.slice(0, 7)}`,
      risks: aiRes.data.risks.join(' '),
      validationPlan: aiRes.data.validationPlan,
      targetFiles: editedPaths,
      unifiedDiff,
      initialStatus: 'PENDING_APPROVAL',
    });

    return jsonOk({ proposal, model: aiRes.model }, 201);
  } catch (err) {
    return jsonError(err, 'github_code_proposal_post');
  }
}
