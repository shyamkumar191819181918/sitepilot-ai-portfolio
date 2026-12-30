import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import http from 'node:http';
import { Pool } from 'pg';
import { closeDbPool } from '@/lib/db/pool';
import { resetServerEnvCacheForTests } from '@/lib/config/env';
import { bootstrapProfile } from '@/lib/db/repositories/profiles';
import { archiveSite, createSite } from '@/lib/db/repositories/sites';
import {
  completeScanWithResults,
  markScanRunning,
  reserveScansAtomic,
} from '@/lib/db/repositories/scans';
import {
  approveProposal,
  claimApprovedProposalForExecution,
  createFixProposal,
  rejectProposal,
  reopenProposal,
} from '@/lib/db/repositories/fixes';
import {
  consumeGitHubOAuthStateAtomic,
  createGitHubOAuthState,
  disconnectGitHubInstallation,
  listGitHubRepositories,
  processGitHubWebhookEvent,
  selectGitHubRepository,
  updateGitHubExecutionFenced,
  upsertGitHubInstallation,
  upsertGitHubRepositories,
} from '@/lib/db/repositories/github';
import { executeApprovedProposalOnGitHub } from '@/lib/github/executor';
import { setTransactionRlsUid } from '@/lib/db/guards';
import { POST as webhookPost } from '@/app/api/github/webhook/route';

const DB_URL =
  process.env.DATABASE_URL ??
  'postgresql://sitepilot_app:local_dev_app_password_change_me@127.0.0.1:5432/sitepilot';
const WEBHOOK_DB_URL =
  process.env.DATABASE_WEBHOOK_URL ??
  'postgresql://sitepilot_webhook:local_dev_webhook_password_change_me@127.0.0.1:5432/sitepilot';

const hasDb = Boolean(process.env.RUN_PG_TESTS === 'true' || process.env.DATABASE_URL);

const VALID_BASE_SHA = '1111111111111111111111111111111111111111';
const MOVED_HEAD_SHA = '2222222222222222222222222222222222222222';
const COMMIT_SHA = '3333333333333333333333333333333333333333';

function makeModDiff(path = 'src/index.ts'): string {
  return [
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1,1 +1,1 @@',
    '-export const a = 1;',
    '+export const a = 2;',
    '',
  ].join('\n');
}

function generateTestRsaKey(): string {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return privateKey;
}

describe.skipIf(!hasDb)('GitHub Ownership, Leases, Recovery, V4 Privileges & Webhook Hardening (PG18)', () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const uid1 = `gh-u1-${runId}`;
  const uid2 = `gh-u2-${runId}`;
  const installIdBase = 70000000 + Math.floor(Math.random() * 1000000);
  const webhookSecret = `whsec_${runId}_test_only`;
  const testAppId = 424242;

  let appPool: Pool;
  let webhookPool: Pool;
  let mockServer: http.Server;
  let mockBaseUrl = '';

  const mockState = {
    headSha: VALID_BASE_SHA,
    permissions: { contents: 'write', pull_requests: 'write' } as Record<string, string>,
    branches: new Map<string, string>(),
    files: new Map<string, string>(),
    prs: new Map<string, { number: number; html_url: string; state: string; head: { sha: string } }>(),
    repoDefaultBranches: new Map<string, string>(),
    installations: new Map<number, { id: number; app_id: number; account: { id: number; login: string; type: 'User' | 'Organization' }; permissions: Record<string, string>; suspended_at: string | null }>(),
    branchCreateCount: 0,
    commitCount: 0,
    prCreateCount: 0,
    failAfterBranchCreate: false,
  };

  function resetMockGitHub() {
    mockState.headSha = VALID_BASE_SHA;
    mockState.permissions = { contents: 'write', pull_requests: 'write' };
    mockState.branches.clear();
    mockState.files.clear();
    mockState.prs.clear();
    mockState.repoDefaultBranches.clear();
    mockState.installations.clear();
    mockState.branchCreateCount = 0;
    mockState.commitCount = 0;
    mockState.prCreateCount = 0;
    mockState.failAfterBranchCreate = false;
  }

  async function seedFinding(uid: string): Promise<{ siteId: string; findingId: string }> {
    const site = await createSite(uid, {
      name: `GH Site ${crypto.randomUUID().slice(0, 4)}`,
      url: `https://gh-${crypto.randomUUID().slice(0, 8)}.example`,
    });
    const res = await reserveScansAtomic(uid, {
      siteId: site.id,
      submittedUrl: site.canonicalUrl,
      devices: ['mobile'],
      dailyQuotaLimit: 50,
    });
    const scanId = res.scans[0]!.id;
    await markScanRunning(uid, scanId);
    const done = await completeScanWithResults(uid, scanId, {
      metadata: {
        schemaVersion: 1,
        sourceEngine: 'test',
        requestedUrl: site.canonicalUrl,
        finalUrl: site.canonicalUrl,
        fetchedAt: new Date().toISOString(),
        labMetrics: {},
        fieldMetrics: {},
        limitations: [],
        categorySummaries: { best_practices: { score: 70, auditCount: 1 } },
      },
      results: [
        {
          category: 'best_practices',
          score: 70,
          scoreSource: 'lab',
          scoreMode: 'lab',
          metricsJson: {},
          rawSummaryJson: {},
        },
      ],
      findings: [
        {
          category: 'best_practices',
          sourceEngine: 'test',
          ruleId: 'test-rule',
          title: 'Update constant',
          description: 'Change value from 1 to 2.',
          severity: 'low',
          priority: 4,
          priorityReason: 'Test',
          evidenceJson: {},
          affectedUrl: site.canonicalUrl,
          recommendedAction: 'Update src/index.ts.',
        },
      ],
    });
    return { siteId: site.id, findingId: done.findings[0]!.id };
  }

  function signWebhook(body: Buffer | string): string {
    return `sha256=${crypto.createHmac('sha256', webhookSecret).update(body).digest('hex')}`;
  }

  beforeAll(async () => {
    mockServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>) : {};

      const json = (status: number, data: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(data));
      };

      const instMatch = /^\/app\/installations\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && instMatch) {
        const id = Number(instMatch[1]);
        const info = mockState.installations.get(id);
        if (!info) return json(404, { message: 'Not Found' });
        return json(200, info);
      }

      if (req.method === 'POST' && /^\/app\/installations\/\d+\/access_tokens$/.test(url.pathname)) {
        return json(201, {
          token: 'ghs_mock_ephemeral_token',
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          permissions: mockState.permissions,
        });
      }

      const repoInfoMatch = /^\/repos\/([^/]+\/[^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && repoInfoMatch) {
        const fullName = decodeURIComponent(repoInfoMatch[1]!);
        const branch = mockState.repoDefaultBranches.get(fullName);
        if (!branch) return json(404, { message: 'Repo not found' });
        return json(200, {
          id: 999001,
          full_name: fullName,
          default_branch: branch,
          private: true,
        });
      }

      const refMatch = /^\/repos\/[^/]+\/[^/]+\/git\/ref\/heads\/(.+)$/.exec(url.pathname);
      if (req.method === 'GET' && refMatch) {
        const rawPath = url.pathname;
        mockState.branches.set(`__last_ref_path__`, rawPath);
        const branch = decodeURIComponent(refMatch[1]!);
        if (branch === 'main') {
          return json(200, { object: { sha: mockState.headSha } });
        }
        const sha = mockState.branches.get(branch);
        if (!sha) return json(404, { message: 'Not Found' });
        return json(200, { object: { sha } });
      }

      if (req.method === 'POST' && /^\/repos\/[^/]+\/[^/]+\/git\/refs$/.test(url.pathname)) {
        const branch = String(body.ref ?? '').replace(/^refs\/heads\//, '');
        if (mockState.branches.has(branch)) {
          return json(422, { message: 'Reference already exists' });
        }
        mockState.branches.set(branch, String(body.sha));
        mockState.branchCreateCount += 1;
        return json(201, { ref: body.ref, object: { sha: body.sha } });
      }

      const contentMatch = /^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/.exec(url.pathname);
      if (req.method === 'GET' && contentMatch) {
        if (mockState.failAfterBranchCreate) {
          return json(500, { message: 'Simulated interruption after branch creation' });
        }
        const filePath = decodeURIComponent(contentMatch[1]!);
        const ref = url.searchParams.get('ref') ?? 'main';
        const content =
          mockState.files.get(`${ref}:${filePath}`) ??
          mockState.files.get(`base:${filePath}`) ??
          'export const a = 1;\n';
        return json(200, {
          path: filePath,
          sha: crypto.createHash('sha1').update(content).digest('hex'),
          size: Buffer.byteLength(content, 'utf8'),
          encoding: 'base64',
          content: Buffer.from(content, 'utf8').toString('base64'),
        });
      }

      if (req.method === 'PUT' && contentMatch) {
        const filePath = decodeURIComponent(contentMatch[1]!);
        const branch = String(body.branch ?? '');
        const decoded = Buffer.from(String(body.content ?? ''), 'base64').toString('utf8');
        mockState.files.set(`${branch}:${filePath}`, decoded);
        mockState.branches.set(branch, COMMIT_SHA);
        mockState.commitCount += 1;
        return json(200, { commit: { sha: COMMIT_SHA } });
      }

      if (req.method === 'GET' && /^\/repos\/[^/]+\/[^/]+\/pulls$/.test(url.pathname)) {
        const headParam = url.searchParams.get('head') ?? '';
        const branch = headParam.split(':')[1] ?? '';
        const existing = mockState.prs.get(branch);
        return json(200, existing ? [existing] : []);
      }

      if (req.method === 'POST' && /^\/repos\/[^/]+\/[^/]+\/pulls$/.test(url.pathname)) {
        const head = String(body.head ?? '');
        mockState.prCreateCount += 1;
        const pr = {
          number: 100 + mockState.prCreateCount,
          html_url: `https://github.com/acme/demo/pull/${100 + mockState.prCreateCount}`,
          state: 'open',
          head: { sha: COMMIT_SHA },
        };
        mockState.prs.set(head, pr);
        return json(201, pr);
      }

      return json(404, { message: `Unhandled mock route: ${req.method} ${url.pathname}` });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Mock server failed to bind');
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;

    process.env.DATABASE_URL = DB_URL;
    process.env.DATABASE_WEBHOOK_URL = WEBHOOK_DB_URL;
    process.env.GITHUB_API_BASE_URL = mockBaseUrl;
    process.env.GITHUB_APP_ID = String(testAppId);
    process.env.GITHUB_APP_PRIVATE_KEY = generateTestRsaKey();
    process.env.GITHUB_WEBHOOK_SECRET = webhookSecret;
    resetServerEnvCacheForTests();

    appPool = new Pool({ connectionString: DB_URL });
    webhookPool = new Pool({ connectionString: WEBHOOK_DB_URL });

    await bootstrapProfile(uid1, { displayName: 'Owner One' });
    await bootstrapProfile(uid2, { displayName: 'Owner Two' });
  });

  afterAll(async () => {
    await appPool.end();
    await webhookPool.end();
    await closeDbPool();
    await new Promise<void>((resolve, reject) =>
      mockServer.close((err) => (err ? reject(err) : resolve()))
    );
  });

  it('stores only hashed OAuth state and enforces single-use, expiry, and UID binding', async () => {
    const created = await createGitHubOAuthState(uid1, {
      purpose: 'install_connect',
      expectedInstallationId: installIdBase,
      ttlSeconds: 300,
    });

    const c = await appPool.connect();
    try {
      await c.query('BEGIN');
      await setTransactionRlsUid(c, uid1);
      const rawCheck = await c.query(
        'SELECT state_hash FROM github_oauth_states WHERE id = $1',
        [created.id]
      );
      expect(rawCheck.rows[0]?.state_hash).toHaveLength(64);
      expect(rawCheck.rows[0]?.state_hash).not.toBe(created.state);
      await c.query('COMMIT');
    } finally {
      c.release();
    }

    await expect(consumeGitHubOAuthStateAtomic(uid2, created.state)).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_OR_EXPIRED_OAUTH_STATE',
    });

    const consumed = await consumeGitHubOAuthStateAtomic(uid1, created.state);
    expect(consumed.expectedInstallationId).toBe(installIdBase);

    await expect(consumeGitHubOAuthStateAtomic(uid1, created.state)).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_OR_EXPIRED_OAUTH_STATE',
    });

    // Explicit expiry test: set expires_at in the past in PostgreSQL and verify rejection
    const expiring = await createGitHubOAuthState(uid1, {
      purpose: 'install_connect',
      expectedInstallationId: installIdBase,
      ttlSeconds: 60,
    });
    const expClient = await appPool.connect();
    try {
      await expClient.query('BEGIN');
      await setTransactionRlsUid(expClient, uid1);
      await expClient.query(
        `UPDATE github_oauth_states SET expires_at = now() - interval '1 minute' WHERE id = $1`,
        [expiring.id]
      );
      await expClient.query('COMMIT');
    } finally {
      expClient.release();
    }
    await expect(consumeGitHubOAuthStateAtomic(uid1, expiring.state)).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_OR_EXPIRED_OAUTH_STATE',
    });
  });

  it('blocks duplicate claims, enforces strict webhook identity (no wildcards), and refuses suspended upsert', async () => {
    const installId = installIdBase + 1;
    const install = await upsertGitHubInstallation(uid1, {
      installationId: installId,
      accountId: 9001,
      accountLogin: 'acme-owner',
      accountType: 'User',
      verifiedGitHubUserId: 9001,
      appId: testAppId,
      permissionsJson: { contents: 'write', pull_requests: 'write' },
    });

    await expect(
      upsertGitHubInstallation(uid2, {
        installationId: installId,
        accountId: 9001,
        accountLogin: 'acme-owner',
        accountType: 'User',
        verifiedGitHubUserId: 9002,
        appId: testAppId,
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'INSTALLATION_ALREADY_CLAIMED' });

    // Missing app_id, wrong app_id, missing account_id, mismatched account_id MUST be rejected / ignored
    await expect(
      processGitHubWebhookEvent({
        deliveryId: `del-no-app-${runId}`,
        event: 'installation',
        action: 'suspend',
        installationId: installId,
        expectedAppId: testAppId,
        appId: null,
        accountId: 9001,
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'MISSING_INSTALLATION_IDENTITY' });

    await expect(
      processGitHubWebhookEvent({
        deliveryId: `del-wrong-app-${runId}`,
        event: 'installation',
        action: 'suspend',
        installationId: installId,
        expectedAppId: testAppId,
        appId: 999999,
        accountId: 9001,
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'GITHUB_APP_MISMATCH' });

    await expect(
      processGitHubWebhookEvent({
        deliveryId: `del-no-acct-${runId}`,
        event: 'installation',
        action: 'suspend',
        installationId: installId,
        expectedAppId: testAppId,
        appId: testAppId,
        accountId: null,
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'MISSING_INSTALLATION_IDENTITY' });

    const mismatchAcct = await processGitHubWebhookEvent({
      deliveryId: `del-bad-acct-${runId}`,
      event: 'installation',
      action: 'suspend',
      installationId: installId,
      expectedAppId: testAppId,
      appId: testAppId,
      accountId: 12345,
    });
    expect(mismatchAcct.applied).toBe(false);

    // Valid suspend succeeds
    const susp = await processGitHubWebhookEvent({
      deliveryId: `del-susp-${runId}`,
      event: 'installation',
      action: 'suspend',
      installationId: installId,
      expectedAppId: testAppId,
      appId: testAppId,
      accountId: 9001,
    });
    expect(susp.applied).toBe(true);

    // Upsert refuses to reactivate suspended install
    await expect(
      upsertGitHubInstallation(uid1, {
        installationId: installId,
        accountId: 9001,
        accountLogin: 'acme-owner',
        accountType: 'User',
        verifiedGitHubUserId: 9001,
        appId: testAppId,
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'INSTALLATION_SUSPENDED' });

    await expect(
      upsertGitHubRepositories(uid1, install.id, [
        { githubRepoId: 1001, fullName: 'acme/demo', defaultBranch: 'main', isPrivate: true },
      ])
    ).rejects.toMatchObject({ statusCode: 409, code: 'INSTALLATION_SUSPENDED' });

    // Valid unsuspend succeeds only with exact matching app_id/account_id & cleared suspended_at
    const goodUnsusp = await processGitHubWebhookEvent({
      deliveryId: `del-unsusp-ok-${runId}`,
      event: 'installation',
      action: 'unsuspend',
      installationId: installId,
      expectedAppId: testAppId,
      appId: testAppId,
      accountId: 9001,
      suspendedAt: null,
    });
    expect(goodUnsusp.applied).toBe(true);

    // Valid deleted disconnects installation
    const delRes = await processGitHubWebhookEvent({
      deliveryId: `del-delete-${runId}`,
      event: 'installation',
      action: 'deleted',
      installationId: installId,
      expectedAppId: testAppId,
      appId: testAppId,
      accountId: 9001,
    });
    expect(delRes.applied).toBe(true);
  });

  it('preserves existing non-main default_branch and fetches authoritative branch for new repos via webhook', async () => {
    resetMockGitHub();
    const installId = installIdBase + 2;
    const install = await upsertGitHubInstallation(uid1, {
      installationId: installId,
      accountId: 9002,
      accountLogin: 'acme-sync',
      accountType: 'User',
      verifiedGitHubUserId: 9002,
      appId: testAppId,
    });
    const repoTrunk = 500000 + Math.floor(Math.random() * 10000);
    const repoNew = repoTrunk + 1;
    const repoRemoved = repoTrunk + 2;

    mockState.installations.set(installId, {
      id: installId,
      app_id: testAppId,
      account: { id: 9002, login: 'acme-sync', type: 'User' },
      permissions: { contents: 'read' },
      suspended_at: null,
    });
    mockState.repoDefaultBranches.set('acme/new-develop', 'develop');

    const initial = await upsertGitHubRepositories(uid1, install.id, [
      { githubRepoId: repoTrunk, fullName: 'acme/trunk-repo', defaultBranch: 'trunk', isPrivate: true },
      { githubRepoId: repoRemoved, fullName: 'acme/temp-repo', defaultBranch: 'main', isPrivate: false },
    ]);

    // Webhook omitting default_branch for existing trunk repo MUST preserve 'trunk',
    // and for NEW repo MUST fetch authoritative 'develop' from mock GitHub API!
    const whPayload = JSON.stringify({
      action: 'added',
      installation: { id: installId, app_id: testAppId, account: { id: 9002 } },
      repositories_added: [
        { id: repoTrunk, full_name: 'acme/trunk-repo', private: true },
        { id: repoNew, full_name: 'acme/new-develop', private: true },
      ],
    });
    const whRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': signWebhook(whPayload),
          'x-github-event': 'installation_repositories',
          'x-github-delivery': `wh-branch-${runId}`,
        },
        body: whPayload,
      })
    );
    expect(whRes.status).toBe(200);

    const reposAfter = await listGitHubRepositories(uid1);
    expect(reposAfter.find((r) => r.githubRepoId === repoTrunk)?.defaultBranch).toBe('trunk');
    expect(reposAfter.find((r) => r.githubRepoId === repoNew)?.defaultBranch).toBe('develop');

    // Archived site link blocked
    const { siteId } = await seedFinding(uid1);
    await archiveSite(uid1, siteId);
    await expect(
      selectGitHubRepository(uid1, { repositoryId: initial[0]!.id, isSelected: true, siteId })
    ).rejects.toMatchObject({ statusCode: 409, code: 'SITE_ARCHIVED' });

    // Reconcile removes absent repo
    await upsertGitHubRepositories(uid1, install.id, [
      { githubRepoId: repoTrunk, fullName: 'acme/trunk-repo', defaultBranch: 'trunk', isPrivate: true },
    ]);
    await expect(
      selectGitHubRepository(uid1, { repositoryId: initial[1]!.id, isSelected: true })
    ).rejects.toMatchObject({ statusCode: 409, code: 'REPOSITORY_REMOVED' });
  });

  it('enforces bounded streaming webhook reads, V4 column-level privileges, and strict role isolation', async () => {
    const installId = installIdBase + 4;
    await upsertGitHubInstallation(uid1, {
      installationId: installId,
      accountId: 9004,
      accountLogin: 'acme-wh',
      accountType: 'User',
      verifiedGitHubUserId: 9004,
      appId: testAppId,
    });

    // Oversized declared Content-Length rejected immediately with 413
    const clRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'content-length': String(600 * 1024),
          'x-hub-signature-256': 'sha256=deadbeef',
          'x-github-event': 'installation',
          'x-github-delivery': `wh-big-cl-${runId}`,
        },
        body: '{}',
      })
    );
    expect(clRes.status).toBe(413);

    // Oversized streamed body without Content-Length stopped mid-stream with 413
    const bigStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(200 * 1024).fill(65);
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const streamRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': 'sha256=deadbeef',
          'x-github-event': 'installation',
          'x-github-delivery': `wh-big-stream-${runId}`,
        },
        body: bigStream,
        // @ts-expect-error Node fetch duplex option for ReadableStream body
        duplex: 'half',
      })
    );
    expect(streamRes.status).toBe(413);

    // Invalid UTF-8 bytes with valid HMAC rejected cleanly with 400
    const badUtf8 = Buffer.from([0xff, 0xfe, 0xfd]);
    const badUtf8Res = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': signWebhook(badUtf8),
          'x-github-event': 'installation',
          'x-github-delivery': `wh-badutf8-${runId}`,
        },
        body: badUtf8,
      })
    );
    expect(badUtf8Res.status).toBe(400);

    // Valid webhook + idempotent replay
    const payload = JSON.stringify({
      action: 'suspend',
      installation: { id: installId, app_id: testAppId, account: { id: 9004 } },
    });
    const deliveryId = `wh-route-${runId}`;
    const okRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': signWebhook(payload),
          'x-github-event': 'installation',
          'x-github-delivery': deliveryId,
        },
        body: payload,
      })
    );
    expect(okRes.status).toBe(200);
    expect(((await okRes.json()) as { applied: boolean }).applied).toBe(true);

    const dupRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': signWebhook(payload),
          'x-github-event': 'installation',
          'x-github-delivery': deliveryId,
        },
        body: payload,
      })
    );
    expect(dupRes.status).toBe(200);
    expect(((await dupRes.json()) as { duplicate: boolean }).duplicate).toBe(true);

    // Invalid HMAC on normal-sized payload MUST return 401
    const badSigRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': `sha256=${'0'.repeat(64)}`,
          'x-github-event': 'installation',
          'x-github-delivery': `wh-badsig-${runId}`,
        },
        body: payload,
      })
    );
    expect(badSigRes.status).toBe(401);
    expect(((await badSigRes.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_WEBHOOK_SIGNATURE'
    );

    // Missing HMAC header MUST return 401
    const noSigRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-github-event': 'installation',
          'x-github-delivery': `wh-nosig-${runId}`,
        },
        body: payload,
      })
    );
    expect(noSigRes.status).toBe(401);

    // Missing x-github-delivery MUST return 400
    const noDelRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': signWebhook(payload),
          'x-github-event': 'installation',
        },
        body: payload,
      })
    );
    expect(noDelRes.status).toBe(400);
    expect(((await noDelRes.json()) as { error: { code: string } }).error.code).toBe(
      'MISSING_WEBHOOK_DELIVERY'
    );

    // Wrong App ID on route MUST return 403 GITHUB_APP_MISMATCH
    const wrongAppPayload = JSON.stringify({
      action: 'suspend',
      installation: { id: installId, app_id: 999999, account: { id: 9004 } },
    });
    const wrongAppRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': signWebhook(wrongAppPayload),
          'x-github-event': 'installation',
          'x-github-delivery': `wh-wrongapp-${runId}`,
        },
        body: wrongAppPayload,
      })
    );
    expect(wrongAppRes.status).toBe(403);
    expect(((await wrongAppRes.json()) as { error: { code: string } }).error.code).toBe(
      'GITHUB_APP_MISMATCH'
    );

    // installation.deleted missing app_id/account.id MUST return 400 (no bypass)
    const delMissingPayload = JSON.stringify({
      action: 'deleted',
      installation: { id: installId },
    });
    const delMissingRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': signWebhook(delMissingPayload),
          'x-github-event': 'installation',
          'x-github-delivery': `wh-del-noid-${runId}`,
        },
        body: delMissingPayload,
      })
    );
    expect(delMissingRes.status).toBe(400);
    expect(((await delMissingRes.json()) as { error: { code: string } }).error.code).toBe(
      'MISSING_INSTALLATION_IDENTITY'
    );

    // Mismatched account ID on unsuspend is NOT applied
    const badAcctUnsuspPayload = JSON.stringify({
      action: 'unsuspend',
      installation: { id: installId, app_id: testAppId, account: { id: 12345 } },
    });
    const badAcctUnsuspRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': signWebhook(badAcctUnsuspPayload),
          'x-github-event': 'installation',
          'x-github-delivery': `wh-badacct-unsusp-${runId}`,
        },
        body: badAcctUnsuspPayload,
      })
    );
    expect(badAcctUnsuspRes.status).toBe(200);
    expect(((await badAcctUnsuspRes.json()) as { applied: boolean }).applied).toBe(false);

    // Missing app_id/account.id triggers authoritative App JWT lookup (valid unsuspend succeeds!)
    mockState.installations.set(installId, {
      id: installId,
      app_id: testAppId,
      account: { id: 9004, login: 'acme-wh', type: 'User' },
      permissions: { contents: 'write', pull_requests: 'write' },
      suspended_at: null,
    });
    const lookupUnsuspPayload = JSON.stringify({
      action: 'unsuspend',
      installation: { id: installId },
    });
    const lookupUnsuspRes = await webhookPost(
      new Request('http://localhost:3000/api/github/webhook', {
        method: 'POST',
        headers: {
          'x-hub-signature-256': signWebhook(lookupUnsuspPayload),
          'x-github-event': 'installation',
          'x-github-delivery': `wh-lookup-unsusp-${runId}`,
        },
        body: lookupUnsuspPayload,
      })
    );
    expect(lookupUnsuspRes.status).toBe(200);
    expect(((await lookupUnsuspRes.json()) as { applied: boolean }).applied).toBe(true);

    // V4 column-level privilege enforcement on sitepilot_webhook
    const wc = await webhookPool.connect();
    try {
      await wc.query('BEGIN');
      await wc.query(`SELECT set_config('app.webhook_installation_id', $1, true)`, [String(installId)]);
      // Allowed columns succeed
      await wc.query(
        `UPDATE github_installations SET status = 'suspended', suspended_at = now() WHERE installation_id = $1`,
        [installId]
      );
      await wc.query('ROLLBACK');

      // Disallowed columns MUST fail with 42501 insufficient_privilege
      for (const stmt of [
        `UPDATE github_installations SET owner_uid = 'hijack' WHERE installation_id = ${installId}`,
        `UPDATE github_installations SET account_id = 1 WHERE installation_id = ${installId}`,
        `UPDATE github_installations SET app_id = 1 WHERE installation_id = ${installId}`,
        `UPDATE github_installations SET permissions_json = '{}'::jsonb WHERE installation_id = ${installId}`,
        `UPDATE github_repositories SET owner_uid = 'hijack' WHERE github_repo_id = 1`,
        `UPDATE github_repositories SET github_repo_id = 2 WHERE github_repo_id = 1`,
      ]) {
        await expect(wc.query(stmt)).rejects.toMatchObject({ code: '42501' });
      }
    } finally {
      wc.release();
    }

    // Unrelated tables remain inaccessible to sitepilot_webhook
    for (const table of ['profiles', 'sites', 'scans', 'findings', 'fix_proposals', 'github_executions', 'github_oauth_states']) {
      await expect(webhookPool.query(`SELECT 1 FROM ${table} LIMIT 1`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    // sitepilot_app cannot access github_webhook_deliveries
    await expect(appPool.query('SELECT 1 FROM github_webhook_deliveries LIMIT 1')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('enforces leases, lock-order concurrency without deadlocks, PR recovery commitSha, and stale SHA rejection', async () => {
    resetMockGitHub();
    const install = await upsertGitHubInstallation(uid1, {
      installationId: installIdBase + 3,
      accountId: 9003,
      accountLogin: 'acme-exec',
      accountType: 'User',
      verifiedGitHubUserId: 9003,
      appId: testAppId,
      permissionsJson: { contents: 'write', pull_requests: 'write' },
    });
    const [repo] = await upsertGitHubRepositories(uid1, install.id, [
      {
        githubRepoId: 600000 + Math.floor(Math.random() * 10000),
        fullName: 'acme/demo',
        defaultBranch: 'main',
        isPrivate: true,
      },
    ]);
    const { findingId } = await seedFinding(uid1);

    const proposal = await createFixProposal(uid1, {
      findingId,
      repositoryId: repo!.id,
      baseCommitSha: VALID_BASE_SHA,
      title: 'Update exported constant',
      problem: 'Value should be 2.',
      proposedChange: 'Change a from 1 to 2.',
      expectedBenefit: 'Matches requirement.',
      risks: 'Low.',
      validationPlan: 'Run tests.',
      targetFiles: ['src/index.ts'],
      unifiedDiff: makeModDiff('src/index.ts'),
      initialStatus: 'PENDING_APPROVAL',
    });
    await approveProposal(uid1, proposal.id, { expectedContentHash: proposal.contentHash });

    // Competing claims: exactly one wins
    const [r1, r2] = await Promise.allSettled([
      claimApprovedProposalForExecution(uid1, { proposalId: proposal.id, repositoryId: repo!.id }),
      claimApprovedProposalForExecution(uid1, { proposalId: proposal.id, repositoryId: repo!.id }),
    ]);
    const winner = r1.status === 'fulfilled' ? r1.value : r2.status === 'fulfilled' ? r2.value : null;
    const loser = r1.status === 'rejected' ? r1.reason : r2.status === 'rejected' ? r2.reason : null;
    expect(winner?.alreadyCompleted).toBe(false);
    expect(loser).toMatchObject({ statusCode: 409, code: 'EXECUTION_IN_PROGRESS' });

    const claimed = winner!;
    if (claimed.alreadyCompleted) throw new Error('Expected active claim');

    // Rejection blocked while active lease held
    await expect(rejectProposal(uid1, proposal.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'EXECUTION_IN_PROGRESS',
    });

    // Wrong lease token blocked
    await expect(
      updateGitHubExecutionFenced(uid1, {
        executionId: claimed.execution.id,
        leaseToken: crypto.randomUUID(),
        expectedStatuses: ['pending'],
        nextStatus: 'branch_created',
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'EXECUTION_LEASE_MISMATCH' });

    // Expire lease in DB & test interrupted recovery with pre-existing PR (persists head.sha!)
    const ec = await appPool.connect();
    try {
      await ec.query('BEGIN');
      await setTransactionRlsUid(ec, uid1);
      await ec.query(
        `UPDATE github_executions SET lease_expires_at = now() - interval '1 minute' WHERE id = $1`,
        [claimed.execution.id]
      );
      await ec.query('COMMIT');
    } finally {
      ec.release();
    }

    mockState.prs.set(claimed.execution.featureBranch, {
      number: 777,
      html_url: 'https://github.com/acme/demo/pull/777',
      state: 'open',
      head: { sha: COMMIT_SHA },
    });
    const recovered = await executeApprovedProposalOnGitHub(uid1, {
      proposalId: proposal.id,
      repositoryId: repo!.id,
    });
    expect(recovered.executionStatus).toBe('pr_opened');
    expect(recovered.prNumber).toBe(777);
    expect(recovered.commitSha).toBe(COMMIT_SHA);
    expect(mockState.prCreateCount).toBe(0);

    // No-op retry guard: existing branch at base SHA with zero commits ahead must NOT open PR
    resetMockGitHub();
    const noopProp = await createFixProposal(uid1, {
      findingId,
      repositoryId: repo!.id,
      baseCommitSha: VALID_BASE_SHA,
      title: 'No-op retry test',
      problem: 'Problem',
      proposedChange: 'Change',
      expectedBenefit: 'Benefit',
      risks: 'Low',
      validationPlan: 'Test',
      targetFiles: ['src/index.ts'],
      unifiedDiff: makeModDiff('src/index.ts'),
      initialStatus: 'PENDING_APPROVAL',
    });
    const noopApp = await approveProposal(uid1, noopProp.id, { expectedContentHash: noopProp.contentHash });
    const noopBranch = `sitepilot/fix-${noopProp.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase()}-${noopApp.review.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase()}`;
    mockState.branches.set(noopBranch, VALID_BASE_SHA);
    mockState.files.set(`${noopBranch}:src/index.ts`, 'export const a = 2;\n');
    await expect(
      executeApprovedProposalOnGitHub(uid1, { proposalId: noopProp.id, repositoryId: repo!.id })
    ).rejects.toMatchObject({ statusCode: 409, code: 'NO_CHANGES_APPLIED' });

    // Stale branch HEAD triggers 409 STALE_BASE_COMMIT
    mockState.headSha = MOVED_HEAD_SHA;
    await expect(
      executeApprovedProposalOnGitHub(uid1, { proposalId: noopProp.id, repositoryId: repo!.id })
    ).rejects.toMatchObject({ statusCode: 409, code: 'STALE_BASE_COMMIT' });

    // Lock-order concurrency: competing select + claim + disconnect complete without 40P01 deadlocks
    const raceInstall = await upsertGitHubInstallation(uid1, {
      installationId: installIdBase + 5,
      accountId: 9005,
      accountLogin: 'acme-lock',
      accountType: 'User',
      verifiedGitHubUserId: 9005,
      appId: testAppId,
    });
    const [raceRepo] = await upsertGitHubRepositories(uid1, raceInstall.id, [
      {
        githubRepoId: 620000 + Math.floor(Math.random() * 10000),
        fullName: 'acme/lock-test',
        defaultBranch: 'main',
        isPrivate: true,
      },
    ]);
    const raceProp = await createFixProposal(uid1, {
      findingId,
      repositoryId: raceRepo!.id,
      baseCommitSha: VALID_BASE_SHA,
      title: 'Lock race test',
      problem: 'P',
      proposedChange: 'C',
      expectedBenefit: 'B',
      risks: 'Low',
      validationPlan: 'V',
      targetFiles: ['src/index.ts'],
      unifiedDiff: makeModDiff('src/index.ts'),
      initialStatus: 'PENDING_APPROVAL',
    });
    await approveProposal(uid1, raceProp.id, { expectedContentHash: raceProp.contentHash });

    const lockResults = await Promise.allSettled([
      selectGitHubRepository(uid1, { repositoryId: raceRepo!.id, isSelected: true }),
      claimApprovedProposalForExecution(uid1, { proposalId: raceProp.id, repositoryId: raceRepo!.id }),
      disconnectGitHubInstallation(uid1, raceInstall.id),
    ]);
    for (const r of lockResults) {
      if (r.status === 'rejected') {
        expect((r.reason as { code?: string })?.code).not.toBe('40P01');
      }
    }

    await rejectProposal(uid1, noopProp.id, { comments: 'Base moved' });
    const reopened = await reopenProposal(uid1, noopProp.id);
    expect(reopened.proposal.version).toBe(2);
  });

  it('executes a fresh approved proposal end-to-end (1 branch, 1 commit, 1 PR) and blocks invalid/tampered executions', async () => {
    resetMockGitHub();
    const install = await upsertGitHubInstallation(uid1, {
      installationId: installIdBase + 6,
      accountId: 9006,
      accountLogin: 'acme-happy',
      accountType: 'User',
      verifiedGitHubUserId: 9006,
      appId: testAppId,
      permissionsJson: { contents: 'write', pull_requests: 'write' },
    });
    const [repo, otherRepo] = await upsertGitHubRepositories(uid1, install.id, [
      {
        githubRepoId: 640000 + Math.floor(Math.random() * 10000),
        fullName: 'acme/happy-demo',
        defaultBranch: 'main',
        isPrivate: true,
      },
      {
        githubRepoId: 650000 + Math.floor(Math.random() * 10000),
        fullName: 'acme/other-demo',
        defaultBranch: 'main',
        isPrivate: true,
      },
    ]);
    const { findingId } = await seedFinding(uid1);

    // Track whether default branch is ever mutated
    const origHeadBefore = mockState.headSha;
    const happyProp = await createFixProposal(uid1, {
      findingId,
      repositoryId: repo!.id,
      baseCommitSha: VALID_BASE_SHA,
      title: 'Happy path constant bump',
      problem: 'Value is 1, should be 2.',
      proposedChange: 'Change exported constant a to 2.',
      expectedBenefit: 'Matches target config.',
      risks: 'Minimal.',
      validationPlan: 'Run unit tests.',
      targetFiles: ['src/index.ts'],
      unifiedDiff: makeModDiff('src/index.ts'),
      initialStatus: 'PENDING_APPROVAL',
    });
    const approved = await approveProposal(uid1, happyProp.id, {
      expectedContentHash: happyProp.contentHash,
    });
    const expectedBranch = `sitepilot/fix-${happyProp.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase()}-${approved.review.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase()}`;

    const execResult = await executeApprovedProposalOnGitHub(uid1, {
      proposalId: happyProp.id,
      repositoryId: repo!.id,
    });
    expect(execResult.executionStatus).toBe('pr_opened');
    expect(execResult.featureBranch).toBe(expectedBranch);
    expect(execResult.prNumber).toBe(101);
    expect(execResult.prUrl).toBe('https://github.com/acme/demo/pull/101');
    expect(execResult.commitSha).toBe(COMMIT_SHA);
    expect(execResult.approvalReviewId).toBe(approved.review.id);
    expect(execResult.diffHash).toBe(
      crypto.createHash('sha256').update(happyProp.unifiedDiff!).digest('hex')
    );
    expect(approved.review.approvedContentHash).toBe(happyProp.contentHash);
    expect(mockState.branchCreateCount).toBe(1);
    expect(mockState.commitCount).toBe(1);
    expect(mockState.prCreateCount).toBe(1);
    expect(mockState.headSha).toBe(origHeadBefore); // default branch untouched
    expect(mockState.files.get(`${expectedBranch}:src/index.ts`)).toBe('export const a = 2;\n');

    // Duplicate execution attempt returns already-completed record without creating another PR
    const dupExec = await executeApprovedProposalOnGitHub(uid1, {
      proposalId: happyProp.id,
      repositoryId: repo!.id,
    });
    expect(dupExec.id).toBe(execResult.id);
    expect(mockState.prCreateCount).toBe(1);
    expect(mockState.branchCreateCount).toBe(1);
    expect(mockState.commitCount).toBe(1);

    // Negative: repository mismatch
    const mismatchProp = await createFixProposal(uid1, {
      findingId,
      repositoryId: repo!.id,
      baseCommitSha: VALID_BASE_SHA,
      title: 'Repo mismatch check',
      problem: 'P',
      proposedChange: 'C',
      expectedBenefit: 'B',
      risks: 'Low',
      validationPlan: 'V',
      targetFiles: ['src/index.ts'],
      unifiedDiff: makeModDiff('src/index.ts'),
      initialStatus: 'PENDING_APPROVAL',
    });
    await approveProposal(uid1, mismatchProp.id, { expectedContentHash: mismatchProp.contentHash });
    await expect(
      executeApprovedProposalOnGitHub(uid1, { proposalId: mismatchProp.id, repositoryId: otherRepo!.id })
    ).rejects.toMatchObject({ statusCode: 409, code: 'REPOSITORY_MISMATCH' });

    // Negative: rejected proposal
    await rejectProposal(uid1, mismatchProp.id, { comments: 'Rejected before execute' });
    await expect(
      executeApprovedProposalOnGitHub(uid1, { proposalId: mismatchProp.id, repositoryId: repo!.id })
    ).rejects.toMatchObject({ statusCode: 403, code: 'APPROVAL_REQUIRED' });

    // Negative: empty target-file list with diff rejected
    await expect(
      createFixProposal(uid1, {
        findingId,
        repositoryId: repo!.id,
        baseCommitSha: VALID_BASE_SHA,
        title: 'Empty target list',
        problem: 'P',
        proposedChange: 'C',
        expectedBenefit: 'B',
        risks: 'Low',
        validationPlan: 'V',
        targetFiles: [],
        unifiedDiff: makeModDiff('src/index.ts'),
        initialStatus: 'PENDING_APPROVAL',
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'EMPTY_TARGET_FILES' });

    // Negative: secret-containing patch rejected before storage/execution
    const syntheticCredKey = 'API' + '_KEY';
    const syntheticCredVal = 'fake_secret_' + '998877665544';
    const secretDiff = [
      '--- a/src/index.ts',
      '+++ b/src/index.ts',
      '@@ -1,1 +1,1 @@',
      '-export const a = 1;',
      `+export const ${syntheticCredKey} = "${syntheticCredVal}";`,
      '',
    ].join('\n');
    await expect(
      createFixProposal(uid1, {
        findingId,
        repositoryId: repo!.id,
        baseCommitSha: VALID_BASE_SHA,
        title: 'Secret diff check',
        problem: 'P',
        proposedChange: 'C',
        expectedBenefit: 'B',
        risks: 'Low',
        validationPlan: 'V',
        targetFiles: ['src/index.ts'],
        unifiedDiff: secretDiff,
        initialStatus: 'PENDING_APPROVAL',
      })
    ).rejects.toMatchObject({ statusCode: 422, code: 'SECRET_DETECTED_IN_PATCH' });

    // Negative: modified proposal content fails approval hash verification
    const tamperProp = await createFixProposal(uid1, {
      findingId,
      repositoryId: repo!.id,
      baseCommitSha: VALID_BASE_SHA,
      title: 'Hash tamper check',
      problem: 'P',
      proposedChange: 'C',
      expectedBenefit: 'B',
      risks: 'Low',
      validationPlan: 'V',
      targetFiles: ['src/index.ts'],
      unifiedDiff: makeModDiff('src/index.ts'),
      initialStatus: 'PENDING_APPROVAL',
    });
    await approveProposal(uid1, tamperProp.id, { expectedContentHash: tamperProp.contentHash });
    const tc = await appPool.connect();
    try {
      await tc.query('BEGIN');
      await setTransactionRlsUid(tc, uid1);
      await tc.query(`UPDATE fix_proposals SET title = 'Tampered after approval' WHERE id = $1`, [
        tamperProp.id,
      ]);
      await tc.query('COMMIT');
    } finally {
      tc.release();
    }
    await expect(
      executeApprovedProposalOnGitHub(uid1, { proposalId: tamperProp.id, repositoryId: repo!.id })
    ).rejects.toMatchObject({ statusCode: 409, code: 'PROPOSAL_HASH_MISMATCH' });

    // Slash branch ref path preserves literal '/' per GitHub REST API (release/v1.2)
    const { getBranchHeadSha } = await import('@/lib/github/app-client');
    mockState.branches.set('release/v1.2', VALID_BASE_SHA);
    const slashSha = await getBranchHeadSha('ghs_mock_ephemeral_token', 'acme/demo', 'release/v1.2');
    expect(slashSha).toBe(VALID_BASE_SHA);
    expect(mockState.branches.get('__last_ref_path__')).toBe(
      '/repos/acme/demo/git/ref/heads/release/v1.2'
    );

    // Legacy NULL app_id / account_id row MUST fail closed on webhook suspend
    const legacyInstallId = installIdBase + 99;
    const legacyRec = await upsertGitHubInstallation(uid1, {
      installationId: legacyInstallId,
      accountId: 9099,
      accountLogin: 'acme-legacy',
      accountType: 'User',
      verifiedGitHubUserId: 9099,
      appId: testAppId,
    });
    const lcNull = await appPool.connect();
    try {
      await lcNull.query('BEGIN');
      await setTransactionRlsUid(lcNull, uid1);
      await lcNull.query(`UPDATE github_installations SET app_id = NULL WHERE id = $1`, [
        legacyRec.id,
      ]);
      await lcNull.query('COMMIT');
    } finally {
      lcNull.release();
    }
    const legacySusp = await processGitHubWebhookEvent({
      deliveryId: `del-legacy-null-${runId}`,
      event: 'installation',
      action: 'suspend',
      installationId: legacyInstallId,
      expectedAppId: testAppId,
      appId: testAppId,
      accountId: 9099,
    });
    expect(legacySusp.applied).toBe(false);

    // Negative: lost/expired execution lease blocks subsequent fenced state update
    const leaseProp = await createFixProposal(uid1, {
      findingId,
      repositoryId: repo!.id,
      baseCommitSha: VALID_BASE_SHA,
      title: 'Expired lease fencing check',
      problem: 'P',
      proposedChange: 'C',
      expectedBenefit: 'B',
      risks: 'Low',
      validationPlan: 'V',
      targetFiles: ['src/index.ts'],
      unifiedDiff: makeModDiff('src/index.ts'),
      initialStatus: 'PENDING_APPROVAL',
    });
    await approveProposal(uid1, leaseProp.id, { expectedContentHash: leaseProp.contentHash });
    const leaseClaim = await claimApprovedProposalForExecution(uid1, {
      proposalId: leaseProp.id,
      repositoryId: repo!.id,
    });
    if (leaseClaim.alreadyCompleted) throw new Error('Expected fresh lease');
    const lc = await appPool.connect();
    try {
      await lc.query('BEGIN');
      await setTransactionRlsUid(lc, uid1);
      await lc.query(
        `UPDATE github_executions SET lease_expires_at = now() - interval '2 minutes' WHERE id = $1`,
        [leaseClaim.execution.id]
      );
      await lc.query('COMMIT');
    } finally {
      lc.release();
    }
    await expect(
      updateGitHubExecutionFenced(uid1, {
        executionId: leaseClaim.execution.id,
        leaseToken: leaseClaim.leaseToken,
        expectedStatuses: ['pending'],
        nextStatus: 'branch_created',
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'EXECUTION_LEASE_EXPIRED' });
  });
});
