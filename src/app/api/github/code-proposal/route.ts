import { createTwoFilesPatch } from 'diff';
import { authenticateRequest } from '@/lib/auth/session';
import { getFindingById } from '@/lib/db/repositories/scans';
import { getGitHubRepositoryWithInstallation } from '@/lib/db/repositories/github';
import { consumeAiQuota } from '@/lib/db/repositories/usage';
import { createFixProposal } from '@/lib/db/repositories/fixes';
import {
  getBranchHeadSha,
  getRepositoryFileContent,
  mintInstallationAccessToken,
} from '@/lib/github/app-client';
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

    const found = await getFindingById(auth.user.uid, body.findingId);
    if (!found) throw new AppError(404, 'FINDING_NOT_FOUND', 'Finding not found.');

    const bundle = await getGitHubRepositoryWithInstallation(auth.user.uid, body.repositoryId);
    if (!bundle) throw new AppError(404, 'REPOSITORY_NOT_FOUND', 'Repository not found.');
    if (bundle.installation.status !== 'active') {
      throw new AppError(409, 'INSTALLATION_INACTIVE', 'GitHub App installation is disconnected.');
    }

    const { token } = await mintInstallationAccessToken(bundle.installation.installationId);
    const baseCommitSha = await getBranchHeadSha(
      token,
      bundle.repository.fullName,
      bundle.repository.defaultBranch
    );

    const originalFiles = await Promise.all(
      body.targetPaths.map((filePath) =>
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
    for (const edit of aiRes.data.fileEdits) {
      if (!allowedPaths.has(edit.path)) {
        throw new AppError(
          502,
          'AI_UNAUTHORIZED_FILE_EDIT',
          `AI proposed editing "${edit.path}", which was not in the selected target files.`
        );
      }
      const before = originalMap.get(edit.path) ?? '';
      const diffText = createTwoFilesPatch(
        `a/${edit.path}`,
        `b/${edit.path}`,
        before,
        edit.updatedContent,
        'base',
        'proposed'
      );
      patches.push(diffText);
      editedPaths.push(edit.path);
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
