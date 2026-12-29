import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';
import { logger } from '@/lib/utils/logger';

export interface StructuredAiResult<T> {
  data: T;
  model: string;
  latencyMs: number;
}

/**
 * Official @google/genai Interactions API adapter.
 * Uses server-configured model name (default: gemini-helium) and store: false
 * so user audit/repository data is not retained server-side by the model API.
 */
export async function generateStructuredJson<T>(input: {
  systemInstruction: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
  zodSchema: z.ZodType<T>;
}): Promise<StructuredAiResult<T>> {
  const env = getServerEnv();

  if (!env.ENABLE_AI_FEATURES) {
    throw new AppError(503, 'AI_DISABLED', 'AI features are currently disabled.');
  }
  if (!env.GEMINI_API_KEY) {
    throw new AppError(
      503,
      'AI_NOT_CONFIGURED',
      'Gemini API credentials are not configured on the server.'
    );
  }
  if (input.prompt.length > env.GEMINI_MAX_INPUT_CHARS * 2) {
    throw new AppError(413, 'AI_INPUT_TOO_LARGE', 'Prompt input exceeds the configured safety limit.');
  }

  const client = new GoogleGenAI({
    apiKey: env.GEMINI_API_KEY,
    httpOptions: {
      timeout: env.GEMINI_TIMEOUT_MS,
    },
  });

  let lastError: unknown;
  const maxAttempts = env.GEMINI_MAX_RETRIES + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const start = Date.now();
    try {
      const interaction = await client.interactions.create({
        model: env.GEMINI_MODEL,
        system_instruction: input.systemInstruction,
        input: input.prompt,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: input.jsonSchema,
        },
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        throw new AppError(502, 'AI_EMPTY_RESPONSE', 'Gemini returned an empty response.');
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new AppError(502, 'AI_INVALID_JSON', 'Gemini returned malformed JSON output.');
      }

      const validated = input.zodSchema.safeParse(parsedJson);
      if (!validated.success) {
        throw new AppError(
          502,
          'AI_SCHEMA_MISMATCH',
          'Gemini output did not match the required structured schema.'
        );
      }

      return {
        data: validated.data,
        model: env.GEMINI_MODEL,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      lastError = err;
      const status = (err as { status?: number })?.status;
      const isRetryable =
        status === 429 || status === 503 || status === 504 || (err instanceof Error && /timeout|ECONNRESET/i.test(err.message));

      if (err instanceof AppError && !['AI_EMPTY_RESPONSE'].includes(err.code)) {
        throw err;
      }

      if (!isRetryable || attempt >= maxAttempts) {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }

  logger.warn('gemini_request_failed', {
    model: env.GEMINI_MODEL,
    errorName: lastError instanceof Error ? lastError.name : typeof lastError,
  });

  if (lastError instanceof AppError) throw lastError;
  const errStatus = (lastError as { status?: number })?.status;
  if (errStatus === 429) {
    throw new AppError(429, 'AI_RATE_LIMITED', 'Gemini API rate limit reached. Please retry shortly.');
  }
  if (errStatus === 503 || errStatus === 504) {
    throw new AppError(503, 'AI_UNAVAILABLE', 'Gemini AI service is temporarily unavailable.');
  }
  throw new AppError(502, 'AI_PROVIDER_ERROR', 'Failed to generate AI analysis. Your saved audit report is unaffected.');
}
