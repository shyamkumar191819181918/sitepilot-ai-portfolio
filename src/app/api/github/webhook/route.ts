import {
  getExistingWebhookRepoIds,
  processGitHubWebhookEvent,
} from '@/lib/db/repositories/github';
import { getServerEnv } from '@/lib/config/env';
import {
  getInstallationInfo,
  getRepositoryInfo,
  mintInstallationAccessToken,
  verifyGitHubWebhookSignature,
} from '@/lib/github/app-client';
import { jsonError, jsonOk, readBoundedRawBytes } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { logger } from '@/lib/utils/logger';

export const dynamic = 'force-dynamic';

const MAX_WEBHOOK_BYTES = 512 * 1024;

interface WebhookPayload {
  action?: unknown;
  installation?: {
    id?: unknown;
    app_id?: unknown;
    suspended_at?: unknown;
    account?: { id?: unknown };
  };
  repositories_added?: Array<{
    id?: unknown;
    full_name?: unknown;
    default_branch?: unknown;
    private?: unknown;
  }>;
  repositories_removed?: Array<{ id?: unknown }>;
}

function toPositiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

export async function POST(request: Request) {
  try {
    // 1. Streaming byte cap (rejects oversized Content-Length immediately AND stops chunked overflow)
    const rawBytes = await readBoundedRawBytes(request, MAX_WEBHOOK_BYTES, {
      allowEmpty: true,
    });

    // 2. Verify HMAC-SHA256 strictly against exact original raw bytes BEFORE decoding/parsing
    const sig = request.headers.get('x-hub-signature-256');
    if (!verifyGitHubWebhookSignature(rawBytes, sig)) {
      throw new AppError(
        401,
        'INVALID_WEBHOOK_SIGNATURE',
        'Webhook signature verification failed.'
      );
    }

    const deliveryId = request.headers.get('x-github-delivery')?.trim() ?? '';
    if (!deliveryId) {
      throw new AppError(400, 'MISSING_WEBHOOK_DELIVERY', 'Missing x-github-delivery header.');
    }

    const event = (request.headers.get('x-github-event') ?? 'unknown').trim();

    // 3. Strict UTF-8 decode + JSON parse ONLY after HMAC verification
    let rawText: string;
    try {
      rawText = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
    } catch {
      throw new AppError(400, 'INVALID_WEBHOOK_ENCODING', 'Webhook body must be valid UTF-8.');
    }

    let payload: WebhookPayload;
    try {
      payload = JSON.parse(rawText) as WebhookPayload;
    } catch {
      throw new AppError(400, 'INVALID_WEBHOOK_JSON', 'Webhook body must be valid JSON.');
    }

    const action = typeof payload.action === 'string' ? payload.action : null;
    const installationId = toPositiveInt(payload.installation?.id);

    // 4. Enforce exact App ID and immutable account ID for installation-scoped events
    const env = getServerEnv();
    const expectedAppId = Number(env.GITHUB_APP_ID);
    if (!Number.isInteger(expectedAppId) || expectedAppId <= 0) {
      throw new AppError(
        503,
        'GITHUB_APP_NOT_CONFIGURED',
        'GITHUB_APP_ID must be configured to validate GitHub webhooks.'
      );
    }

    let appId = toPositiveInt(payload.installation?.app_id);
    let accountId = toPositiveInt(payload.installation?.account?.id);
    const suspendedAt =
      typeof payload.installation?.suspended_at === 'string'
        ? payload.installation.suspended_at
        : null;

    if (installationId !== null) {
      // Never treat missing app_id or account_id as a wildcard.
      if (appId !== null && appId !== expectedAppId) {
        throw new AppError(
          403,
          'GITHUB_APP_MISMATCH',
          'Webhook installation app_id does not match this GitHub App.'
        );
      }

      // If payload omitted app_id or account.id, fetch authoritative metadata via App JWT
      // (skip for installation.deleted, where GitHub has already removed the installation record).
      if (appId === null || accountId === null) {
        if (event === 'installation' && action === 'deleted') {
          if (appId === null || accountId === null) {
            throw new AppError(
              400,
              'MISSING_INSTALLATION_IDENTITY',
              'installation.deleted webhook is missing required app_id or account.id.'
            );
          }
        } else {
          const authInfo = await getInstallationInfo(installationId);
          appId = authInfo.app_id;
          accountId = authInfo.account.id;
          if (appId !== expectedAppId) {
            throw new AppError(
              403,
              'GITHUB_APP_MISMATCH',
              'Authoritative installation app_id does not match this GitHub App.'
            );
          }
        }
      }
    }

    // 5. Prepare repositories_added WITHOUT ever guessing 'main' as default_branch
    let repositoriesAdded:
      | Array<{
          id: number;
          full_name: string;
          default_branch: string | null;
          private: boolean;
        }>
      | undefined;

    if (Array.isArray(payload.repositories_added)) {
      const rawAdded = payload.repositories_added
        .map((r) => {
          const id = toPositiveInt(r.id);
          const fullName = typeof r.full_name === 'string' ? r.full_name : '';
          if (!id || !fullName) return null;
          return {
            id,
            full_name: fullName,
            default_branch:
              typeof r.default_branch === 'string' && r.default_branch.trim().length > 0
                ? r.default_branch.trim()
                : null,
            private: Boolean(r.private),
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);

      if (installationId !== null && event === 'installation_repositories' && action === 'added') {
        const missingBranch = rawAdded.filter((r) => r.default_branch === null);
        if (missingBranch.length > 0) {
          const existingIds = await getExistingWebhookRepoIds(
            installationId,
            missingBranch.map((r) => r.id)
          );
          const newReposNeedingLookup = missingBranch.filter((r) => !existingIds.has(r.id));
          if (newReposNeedingLookup.length > 0) {
            const { token } = await mintInstallationAccessToken(installationId);
            for (const repo of newReposNeedingLookup) {
              const info = await getRepositoryInfo(token, repo.full_name);
              repo.default_branch = info.default_branch;
            }
          }
        }
      }

      repositoriesAdded = rawAdded;
    }

    const repositoriesRemoved = Array.isArray(payload.repositories_removed)
      ? payload.repositories_removed
          .map((r) => {
            const id = toPositiveInt(r.id);
            return id ? { id } : null;
          })
          .filter((r): r is NonNullable<typeof r> => r !== null)
      : undefined;

    const result = await processGitHubWebhookEvent({
      deliveryId,
      event,
      action,
      installationId,
      expectedAppId,
      appId,
      accountId,
      suspendedAt,
      repositoriesAdded,
      repositoriesRemoved,
    });

    logger.info('github_webhook_processed', {
      event,
      action,
      deliveryId,
      duplicate: result.duplicate,
      applied: result.applied,
      outcome: result.outcome,
    });

    return jsonOk({
      received: true,
      event,
      action,
      deliveryId,
      duplicate: result.duplicate,
      applied: result.applied,
      outcome: result.outcome,
    });
  } catch (err) {
    return jsonError(err, 'github_webhook_post');
  }
}
