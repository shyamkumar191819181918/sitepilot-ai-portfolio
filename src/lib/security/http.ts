import { NextResponse } from 'next/server';
import { AppError, isAppError, mapDatabaseError } from '@/lib/utils/errors';
import { logger } from '@/lib/utils/logger';

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024; // 64 KiB
export const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
  Pragma: 'no-cache',
} as const;

/**
 * Reads a request body as raw bytes with strict streaming byte-size enforcement.
 * Rejects declared Content-Length > maxBytes immediately and stops reading as soon
 * as the stream exceeds maxBytes (handles chunked / missing Content-Length safely).
 */
export async function readBoundedRawBytes(
  request: Request,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES,
  options: { allowEmpty?: boolean } = {}
): Promise<Buffer> {
  const contentLength = request.headers.get('content-length');
  if (contentLength) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds maximum size of ${maxBytes} bytes.`);
    }
  }

  const reader = request.body?.getReader();
  if (!reader) {
    if (options.allowEmpty) return Buffer.alloc(0);
    throw new AppError(400, 'EMPTY_BODY', 'Request body is required.');
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds maximum size of ${maxBytes} bytes.`);
    }
    chunks.push(value);
  }

  if (totalBytes === 0 && !options.allowEmpty) {
    throw new AppError(400, 'EMPTY_BODY', 'Request body is required.');
  }

  return Buffer.concat(chunks);
}

/**
 * Reads and parses a JSON request body with strict byte-size enforcement.
 */
export async function readBoundedJson(
  request: Request,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES
): Promise<unknown> {
  const rawBytes = await readBoundedRawBytes(request, maxBytes);
  const rawText = rawBytes.toString('utf8');
  try {
    return JSON.parse(rawText);
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
}

export function jsonOk<T>(data: T, status = 200, extraHeaders?: HeadersInit): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

export function jsonError(err: unknown, context?: string): NextResponse {
  let appErr: AppError;
  if (isAppError(err)) {
    appErr = err;
  } else if ((err as { code?: string })?.code) {
    appErr = mapDatabaseError(err);
  } else {
    appErr = new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
  }

  if (appErr.statusCode >= 500) {
    logger.error(context ?? 'api_error', {
      code: appErr.code,
      statusCode: appErr.statusCode,
      errName: err instanceof Error ? err.name : typeof err,
    });
  }

  return NextResponse.json(
    {
      error: {
        code: appErr.code,
        message: appErr.message,
        ...(appErr.details ? { details: appErr.details } : {}),
      },
    },
    {
      status: appErr.statusCode,
      headers: NO_STORE_HEADERS,
    }
  );
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}
