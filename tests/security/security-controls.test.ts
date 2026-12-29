import { describe, expect, it } from 'vitest';
import { scanTextForSecrets } from '@/lib/security/secret-scan';
import { assertCsrfValid, generateCsrfToken } from '@/lib/security/csrf';
import { authenticateRequest } from '@/lib/auth/session';
import { createSiteSchema, parseOrThrow } from '@/lib/validation/schemas';
import { parseFiniteNumber } from '@/lib/utils/numeric';
import { verifyGitHubWebhookSignature } from '@/lib/github/app-client';
import { resetServerEnvCacheForTests } from '@/lib/config/env';
import crypto from 'node:crypto';

describe('Security Controls', () => {
  it('detects secrets added in unified diffs while allowing secret removals', () => {
    const removedSecretDiff = `--- a/.env\n+++ b/.env\n-API_KEY=ghp_${'a'.repeat(36)}\n`;
    expect(scanTextForSecrets(removedSecretDiff)).toHaveLength(0);

    const addedSecretDiff = `--- a/app.ts\n+++ b/app.ts\n+const token = "ghp_${'b'.repeat(36)}";\n`;
    const hits = scanTextForSecrets(addedSecretDiff);
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0]?.rule).toBe('github_pat');
  });

  it('validates HMAC double-submit CSRF tokens and rejects mismatches', () => {
    const token = generateCsrfToken();
    const okReq = new Request('http://localhost:3000/api/sites', {
      method: 'POST',
      headers: {
        'x-csrf-token': token,
        origin: 'http://localhost:3000',
      },
    });
    expect(() => assertCsrfValid(okReq, token)).not.toThrow();

    const badReq = new Request('http://localhost:3000/api/sites', {
      method: 'POST',
      headers: { 'x-csrf-token': 'tampered.token' },
    });
    expect(() => assertCsrfValid(badReq, token)).toThrow();

    const crossOriginReq = new Request('http://localhost:3000/api/sites', {
      method: 'POST',
      headers: {
        'x-csrf-token': token,
        origin: 'https://attacker.example',
      },
    });
    expect(() => assertCsrfValid(crossOriginReq, token)).toThrow();
  });

  it('never falls through to cookie auth when Bearer header is malformed', async () => {
    const req = new Request('http://localhost:3000/api/sites', {
      method: 'GET',
      headers: {
        authorization: 'Basic dXNlcjpwYXNz',
        cookie: 'sitepilot_session=some-cookie-value',
      },
    });
    await expect(authenticateRequest(req)).rejects.toMatchObject({
      statusCode: 401,
      code: 'MALFORMED_AUTH_HEADER',
    });
  });

  it('rejects unexpected client fields such as spoofed ownerUid via strict Zod', () => {
    expect(() =>
      parseOrThrow(createSiteSchema, {
        name: 'My Site',
        url: 'https://example.com',
        ownerUid: 'someone-else',
      })
    ).toThrow();
  });

  it('strictly parses PostgreSQL NUMERIC strings and rejects non-finite values', () => {
    expect(parseFiniteNumber('92.50')).toBe(92.5);
    expect(parseFiniteNumber(null)).toBeNull();
    expect(() => parseFiniteNumber('Infinity')).toThrow();
    expect(() => parseFiniteNumber('NaN')).toThrow();
    expect(() => parseFiniteNumber('not-a-number')).toThrow();
  });

  it('verifies GitHub webhook HMAC-SHA256 signatures strictly', () => {
    const prevSecret = process.env.GITHUB_WEBHOOK_SECRET;
    process.env.GITHUB_WEBHOOK_SECRET = 'test-webhook-secret-value-123456';
    resetServerEnvCacheForTests();
    const body = JSON.stringify({ action: 'created' });
    const goodSig = `sha256=${crypto.createHmac('sha256', process.env.GITHUB_WEBHOOK_SECRET).update(body).digest('hex')}`;
    expect(verifyGitHubWebhookSignature(body, goodSig)).toBe(true);
    expect(verifyGitHubWebhookSignature(body, 'sha256=deadbeef')).toBe(false);
    expect(verifyGitHubWebhookSignature(body, null)).toBe(false);
    process.env.GITHUB_WEBHOOK_SECRET = prevSecret;
    resetServerEnvCacheForTests();
  });
});
