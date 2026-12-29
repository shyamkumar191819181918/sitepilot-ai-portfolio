import { verifyGitHubWebhookSignature } from '@/lib/github/app-client';
import { jsonError, jsonOk } from '@/lib/security/http';
import { AppError } from '@/lib/utils/errors';
import { logger } from '@/lib/utils/logger';

export const dynamic = 'force-dynamic';

const MAX_WEBHOOK_BYTES = 512 * 1024;

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_WEBHOOK_BYTES) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Webhook payload exceeds size limit.');
    }

    const sig = request.headers.get('x-hub-signature-256');
    if (!verifyGitHubWebhookSignature(rawBody, sig)) {
      throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Webhook signature verification failed.');
    }

    const event = request.headers.get('x-github-event') ?? 'unknown';
    const deliveryId = request.headers.get('x-github-delivery') ?? 'unknown';

    logger.info('github_webhook_received', { event, deliveryId });

    return jsonOk({ received: true, event, deliveryId });
  } catch (err) {
    return jsonError(err, 'github_webhook_post');
  }
}
