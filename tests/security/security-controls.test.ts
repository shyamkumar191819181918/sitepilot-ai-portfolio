import { describe, expect, it } from 'vitest';
import { scanTextForSecrets, redactSecretsForAiPrompt } from '@/lib/security/secret-scan';
import { assertCsrfValid, generateCsrfToken } from '@/lib/security/csrf';
import { authenticateRequest } from '@/lib/auth/session';
import {
  createFixProposalSchema,
  createSiteSchema,
  githubExecuteProposalSchema,
  parseOrThrow,
} from '@/lib/validation/schemas';
import { parseFiniteNumber } from '@/lib/utils/numeric';
import {
  assertGitHubReadPermission,
  assertGitHubWritePermissions,
  verifyGitHubWebhookSignature,
} from '@/lib/github/app-client';
import { computeProposalContentHash } from '@/lib/db/repositories/fixes';
import { resetServerEnvCacheForTests, getServerEnv } from '@/lib/config/env';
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

  it('detects quoted, single-quoted, and unquoted secret assignments while excluding placeholders & process.env (A12)', () => {
    const cases: Array<[string, boolean, string]> = [
      ['+DB_PASSWORD=supersecretpasswordvalue123\n', true, 'unquoted PASSWORD'],
      ['+API_KEY="actual-secret-value-123456"\n', true, 'double-quoted API_KEY'],
      ["+ACCESS_TOKEN='actual-token-value-123456'\n", true, 'single-quoted ACCESS_TOKEN'],
      ['+const AUTH_TOKEN = "real_auth_token_value_99";\n', true, 'double-quoted AUTH_TOKEN'],
      ['+WEBHOOK_SECRET="whsec_live_value_12345678"\n', true, 'double-quoted WEBHOOK_SECRET'],
      ['API_SECRET=your-secret-placeholder\n', false, 'unquoted placeholder'],
      ['API_KEY="your-api-key-here"\n', false, 'quoted placeholder'],
      ['const k = process.env.API_KEY;\n', false, 'process.env reference'],
      ['API_KEY=process.env.OTHER_API_KEY\n', false, 'unquoted process.env ref'],
      ['-API_KEY="removed_old_secret_value_1234"\n', false, 'deleted diff line'],
    ];

    for (const [sample, shouldFlag, label] of cases) {
      const hits = scanTextForSecrets(sample);
      expect(hits.length > 0, `expected ${label} -> ${shouldFlag}`).toBe(shouldFlag);
    }

    const redacted = redactSecretsForAiPrompt(
      'line1\nMY_API_KEY=AbCdEfGhIjKlMnOpQr\nWEBHOOK_SECRET="RealWebhookVal123456"\nline4'
    );
    expect(redacted).not.toContain('AbCdEfGhIjKlMnOpQr');
    expect(redacted).not.toContain('RealWebhookVal123456');
    expect(redacted).toContain('[REDACTED_SECRET]');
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

  it('rejects unexpected client fields such as spoofed ownerUid and expectedBaseCommitSha via strict Zod', () => {
    expect(() =>
      parseOrThrow(createSiteSchema, {
        name: 'My Site',
        url: 'https://example.com',
        ownerUid: 'someone-else',
      })
    ).toThrow();

    expect(() =>
      parseOrThrow(githubExecuteProposalSchema, {
        repositoryId: '11111111-1111-4111-8111-111111111111',
        expectedBaseCommitSha: 'a'.repeat(40),
      })
    ).toThrow();

    expect(() =>
      parseOrThrow(createFixProposalSchema, {
        unifiedDiff: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n',
        targetFiles: [],
      })
    ).toThrow();
  });

  it('includes ALL reviewer-visible fields in proposal content hash (Finding 2 & A5)', () => {
    const base = {
      title: 'T',
      problem: 'P',
      proposedChange: 'C',
      expectedBenefit: 'B',
      relevantContext: 'ctx',
      risks: 'R',
      validationPlan: 'V',
      targetFiles: ['src/b.ts', 'src/a.ts'],
      unifiedDiff: 'diff',
      repositoryId: '11111111-1111-4111-8111-111111111111',
      baseCommitSha: 'a'.repeat(40),
    };
    const baseHash = computeProposalContentHash(base);
    // Order-independent for targetFiles, case-insensitive for baseCommitSha
    expect(
      computeProposalContentHash({
        ...base,
        targetFiles: ['src/a.ts', 'src/b.ts'],
        baseCommitSha: 'A'.repeat(40),
      })
    ).toBe(baseHash);

    const fieldsToMutate: Array<Partial<typeof base>> = [
      { title: 'T2' },
      { problem: 'P2' },
      { proposedChange: 'C2' },
      { expectedBenefit: 'B2' },
      { relevantContext: 'ctx2' },
      { risks: 'R2' },
      { validationPlan: 'V2' },
      { targetFiles: ['src/a.ts'] },
      { unifiedDiff: 'diff2' },
      { repositoryId: '22222222-2222-4222-8222-222222222222' },
      { baseCommitSha: 'b'.repeat(40) },
    ];
    for (const patch of fieldsToMutate) {
      expect(computeProposalContentHash({ ...base, ...patch })).not.toBe(baseHash);
    }
  });

  it('enforces GitHub read and write permission checks (A9)', () => {
    expect(() => assertGitHubReadPermission({ contents: 'read' })).not.toThrow();
    expect(() => assertGitHubReadPermission({ contents: 'write' })).not.toThrow();
    expect(() => assertGitHubReadPermission({})).toThrow(/contents:read/i);

    expect(() =>
      assertGitHubWritePermissions({ contents: 'write', pull_requests: 'write' })
    ).not.toThrow();
    expect(() =>
      assertGitHubWritePermissions({ contents: 'read', pull_requests: 'write' })
    ).toThrow(/contents:write/i);
  });

  it('enforces HTTPS for GITHUB_API_BASE_URL and GITHUB_OAUTH_BASE_URL in production (A11)', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevApi = process.env.GITHUB_API_BASE_URL;
    const prevOAuth = process.env.GITHUB_OAUTH_BASE_URL;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      process.env.GITHUB_API_BASE_URL = 'http://insecure.example.com';
      process.env.GITHUB_OAUTH_BASE_URL = 'https://github.com';
      resetServerEnvCacheForTests();
      expect(() => getServerEnv()).toThrow(/GITHUB_API_BASE_URL/);

      process.env.GITHUB_API_BASE_URL = 'https://api.github.com';
      process.env.GITHUB_OAUTH_BASE_URL = 'http://insecure.example.com';
      resetServerEnvCacheForTests();
      expect(() => getServerEnv()).toThrow(/GITHUB_OAUTH_BASE_URL/);
    } finally {
      if (prevNodeEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
      else (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      if (prevApi === undefined) delete process.env.GITHUB_API_BASE_URL;
      else process.env.GITHUB_API_BASE_URL = prevApi;
      if (prevOAuth === undefined) delete process.env.GITHUB_OAUTH_BASE_URL;
      else process.env.GITHUB_OAUTH_BASE_URL = prevOAuth;
      resetServerEnvCacheForTests();
    }
  });

  it('strictly parses PostgreSQL NUMERIC strings and rejects non-finite values', () => {
    expect(parseFiniteNumber('92.50')).toBe(92.5);
    expect(parseFiniteNumber(null)).toBeNull();
    expect(() => parseFiniteNumber('Infinity')).toThrow();
    expect(() => parseFiniteNumber('NaN')).toThrow();
    expect(() => parseFiniteNumber('not-a-number')).toThrow();
  });

  it('verifies GitHub webhook HMAC-SHA256 signatures strictly (string & raw Buffer)', () => {
    const prevSecret = process.env.GITHUB_WEBHOOK_SECRET;
    process.env.GITHUB_WEBHOOK_SECRET = 'test-webhook-secret-value-123456';
    resetServerEnvCacheForTests();
    const body = JSON.stringify({ action: 'created' });
    const rawBuf = Buffer.from(body, 'utf8');
    const goodSig = `sha256=${crypto.createHmac('sha256', process.env.GITHUB_WEBHOOK_SECRET).update(rawBuf).digest('hex')}`;
    expect(verifyGitHubWebhookSignature(body, goodSig)).toBe(true);
    expect(verifyGitHubWebhookSignature(rawBuf, goodSig)).toBe(true);
    expect(verifyGitHubWebhookSignature(rawBuf, 'sha256=deadbeef')).toBe(false);
    expect(verifyGitHubWebhookSignature(rawBuf, null)).toBe(false);
    if (prevSecret === undefined) delete process.env.GITHUB_WEBHOOK_SECRET;
    else process.env.GITHUB_WEBHOOK_SECRET = prevSecret;
    resetServerEnvCacheForTests();
  });

  it('rejects invalid installation IDs in app-client and hardens internal redirect sanitizer', async () => {
    const { getInstallationInfo, mintInstallationAccessToken } = await import('@/lib/github/app-client');
    const { sanitizeInternalRedirectPath } = await import('@/lib/security/url-guard');
    await expect(mintInstallationAccessToken(0)).rejects.toMatchObject({ code: 'INVALID_INSTALLATION_ID' });
    await expect(getInstallationInfo(-5)).rejects.toMatchObject({ code: 'INVALID_INSTALLATION_ID' });
    expect(sanitizeInternalRedirectPath('/github/setup?installation_id=123')).toBe(
      '/github/setup?installation_id=123'
    );
    expect(sanitizeInternalRedirectPath('/auth/login?next=https://evil.example')).toBe('/dashboard');
    expect(sanitizeInternalRedirectPath('/ok\nheader')).toBe('/dashboard');
  });
});
