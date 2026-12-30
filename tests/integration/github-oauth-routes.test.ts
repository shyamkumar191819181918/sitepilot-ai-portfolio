import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import http from 'node:http';
import { Pool } from 'pg';
import { closeDbPool } from '@/lib/db/pool';
import { resetServerEnvCacheForTests } from '@/lib/config/env';
import { bootstrapProfile } from '@/lib/db/repositories/profiles';
import { upsertGitHubInstallation } from '@/lib/db/repositories/github';
import { setTransactionRlsUid } from '@/lib/db/guards';
import * as firebaseAdmin from '@/lib/auth/firebase-admin';
import { logger } from '@/lib/utils/logger';
import { POST as connectStartPost } from '@/app/api/github/connect/start/route';
import { GET as oauthCallbackGet } from '@/app/api/github/callback/route';

const DB_URL =
  process.env.DATABASE_URL ??
  'postgresql://sitepilot_app:local_dev_app_password_change_me@127.0.0.1:5432/sitepilot';

const hasDb = Boolean(process.env.RUN_PG_TESTS === 'true' || process.env.DATABASE_URL);

function generateTestRsaKey(): string {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return privateKey;
}

describe.skipIf(!hasDb)('GitHub OAuth Start & Callback Route Handlers (PG18 + Mock GitHub)', () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const uid1 = `oauth-u1-${runId}`;
  const uid2 = `oauth-u2-${runId}`;
  const appUrl = 'http://localhost:3000';
  const testAppId = 515151;
  const testClientId = `Iv1.mockclient_${runId}`;
  const testClientSecret = `mock_client_secret_${runId}`;
  const installIdBase = 80000000 + Math.floor(Math.random() * 1000000);
  const ephemeralUserToken = `mock_ephemeral_oauth_token_${runId}`;

  const tokenToUid = new Map<string, string>([
    [`session-u1-${runId}`, uid1],
    [`session-u2-${runId}`, uid2],
  ]);

  let appPool: Pool;
  let mockServer: http.Server;
  let mockBaseUrl = '';

  const oauthMock = {
    exchangeStatus: 200,
    exchangeBody: {} as Record<string, unknown>,
    user: { id: 77001, login: 'octo-dev' },
    installationsPages: new Map<number, Array<{
      id: number;
      app_id: number;
      account: { id: number; login: string; type: 'User' | 'Organization' };
      permissions: Record<string, string>;
      suspended_at: string | null;
    }>>(),
    totalInstallations: undefined as number | undefined,
    appInstallations: new Map<number, {
      id: number;
      app_id: number;
      account: { id: number; login: string; type: 'User' | 'Organization' };
      permissions: Record<string, string>;
      suspended_at: string | null;
    }>(),
    orgMemberships: new Map<string, { state: string; role: string }>(),
    repos: [] as Array<{
      id: number;
      full_name: string;
      default_branch: string;
      private: boolean;
      description: string | null;
      language: string | null;
    }>,
    lastTokenExchangeBody: null as Record<string, unknown> | null,
    userEndpointCalled: 0,
    installationsPagesRequested: [] as number[],
  };

  function resetMock() {
    oauthMock.exchangeStatus = 200;
    oauthMock.exchangeBody = { access_token: ephemeralUserToken };
    oauthMock.user = { id: 77001, login: 'octo-dev' };
    oauthMock.installationsPages.clear();
    oauthMock.totalInstallations = undefined;
    oauthMock.appInstallations.clear();
    oauthMock.orgMemberships.clear();
    oauthMock.repos = [
      {
        id: 300000 + Math.floor(Math.random() * 10000),
        full_name: 'octo-dev/portfolio',
        default_branch: 'main',
        private: true,
        description: 'Demo repo',
        language: 'TypeScript',
      },
    ];
    oauthMock.lastTokenExchangeBody = null;
    oauthMock.userEndpointCalled = 0;
    oauthMock.installationsPagesRequested = [];
  }

  function makeSessionHeaders(sessionKey: string): Record<string, string> {
    return {
      cookie: `sitepilot_session=${sessionKey}`,
    };
  }

  async function startOAuth(sessionKey: string, body: Record<string, unknown> = {}) {
    const req = new Request(`${appUrl}/api/github/connect/start`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${sessionKey}-${'x'.repeat(24)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const res = await connectStartPost(req);
    const json = (await res.json()) as {
      authorizeUrl: string;
      redirectUri: string;
      expiresAt: string;
    };
    const state = new URL(json.authorizeUrl).searchParams.get('state') ?? '';
    return { res, json, state };
  }

  async function callCallback(params: Record<string, string>, sessionKey?: string) {
    const u = new URL(`${appUrl}/api/github/callback`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const req = new Request(u.toString(), {
      method: 'GET',
      headers: sessionKey ? makeSessionHeaders(sessionKey) : {},
    });
    return oauthCallbackGet(req);
  }

  beforeAll(async () => {
    vi.spyOn(firebaseAdmin, 'verifyFirebaseIdToken').mockImplementation(async (token) => {
      const prefix = Array.from(tokenToUid.keys()).find((k) => token.startsWith(k));
      if (!prefix) throw new Error('Invalid bearer token');
      const uid = tokenToUid.get(prefix)!;
      return { uid, email: `${uid}@example.test`, name: uid, authTime: 1, exp: 9999999999 };
    });
    vi.spyOn(firebaseAdmin, 'verifyFirebaseSessionCookie').mockImplementation(async (cookie) => {
      const uid = tokenToUid.get(cookie);
      if (!uid) throw new Error('Invalid session cookie');
      return { uid, email: `${uid}@example.test`, name: uid, authTime: 1, exp: 9999999999 };
    });

    mockServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>) : {};

      const json = (status: number, data: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(data));
      };

      if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
        oauthMock.lastTokenExchangeBody = body;
        return json(oauthMock.exchangeStatus, oauthMock.exchangeBody);
      }

      if (req.method === 'GET' && url.pathname === '/user') {
        oauthMock.userEndpointCalled += 1;
        if (req.headers.authorization !== `Bearer ${ephemeralUserToken}`) {
          return json(401, { message: 'Bad credentials' });
        }
        return json(200, oauthMock.user);
      }

      if (req.method === 'GET' && url.pathname === '/user/installations') {
        if (req.headers.authorization !== `Bearer ${ephemeralUserToken}`) {
          return json(401, { message: 'Bad credentials' });
        }
        const page = Number(url.searchParams.get('page') ?? '1');
        oauthMock.installationsPagesRequested.push(page);
        const batch = oauthMock.installationsPages.get(page) ?? [];
        return json(200, {
          total_count: oauthMock.totalInstallations ?? batch.length,
          installations: batch,
        });
      }

      const appInstMatch = /^\/app\/installations\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && appInstMatch) {
        const id = Number(appInstMatch[1]);
        const info = oauthMock.appInstallations.get(id);
        if (!info) return json(404, { message: 'Not Found' });
        return json(200, info);
      }

      const orgMatch = /^\/user\/memberships\/orgs\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && orgMatch) {
        const org = decodeURIComponent(orgMatch[1]!);
        const membership = oauthMock.orgMemberships.get(org);
        if (!membership) return json(404, { message: 'Not found' });
        return json(200, membership);
      }

      if (req.method === 'POST' && /^\/app\/installations\/\d+\/access_tokens$/.test(url.pathname)) {
        return json(201, {
          token: 'ghs_mock_install_token',
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          permissions: { contents: 'write', pull_requests: 'write' },
        });
      }

      if (req.method === 'GET' && url.pathname === '/installation/repositories') {
        return json(200, {
          total_count: oauthMock.repos.length,
          repositories: oauthMock.repos,
        });
      }

      return json(404, { message: `Unhandled mock path: ${req.method} ${url.pathname}` });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Mock OAuth server failed to bind');
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;

    process.env.DATABASE_URL = DB_URL;
    process.env.APP_URL = appUrl;
    process.env.GITHUB_API_BASE_URL = mockBaseUrl;
    process.env.GITHUB_OAUTH_BASE_URL = mockBaseUrl;
    process.env.GITHUB_APP_ID = String(testAppId);
    process.env.GITHUB_APP_CLIENT_ID = testClientId;
    process.env.GITHUB_APP_CLIENT_SECRET = testClientSecret;
    process.env.GITHUB_APP_PRIVATE_KEY = generateTestRsaKey();
    resetServerEnvCacheForTests();

    appPool = new Pool({ connectionString: DB_URL });
    await bootstrapProfile(uid1, { displayName: 'OAuth User 1' });
    await bootstrapProfile(uid2, { displayName: 'OAuth User 2' });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await appPool.end();
    await closeDbPool();
    await new Promise<void>((resolve, reject) =>
      mockServer.close((err) => (err ? reject(err) : resolve()))
    );
  });

  beforeEach(() => {
    resetMock();
  });

  it('rejects unauthenticated OAuth start (401) and persists only SHA-256 hashed expiring state on authenticated start', async () => {
    const unauth = await connectStartPost(
      new Request(`${appUrl}/api/github/connect/start`, { method: 'POST', body: '{}' })
    );
    expect(unauth.status).toBe(401);

    const { res, json, state } = await startOAuth(`session-u1-${runId}`, {
      purpose: 'install_connect',
      expectedInstallationId: installIdBase + 10,
    });
    expect(res.status).toBe(200);
    expect(state.length).toBeGreaterThanOrEqual(32);

    const authUrl = new URL(json.authorizeUrl);
    expect(authUrl.pathname).toBe('/login/oauth/authorize');
    expect(authUrl.searchParams.get('client_id')).toBe(testClientId);
    expect(authUrl.searchParams.get('redirect_uri')).toBe(`${appUrl}/api/github/callback`);
    expect(json.redirectUri).toBe(`${appUrl}/api/github/callback`);
    expect(new Date(json.expiresAt).getTime()).toBeGreaterThan(Date.now() + 60_000);

    const expectedHash = crypto.createHash('sha256').update(state).digest('hex');
    const c = await appPool.connect();
    try {
      await c.query('BEGIN');
      await setTransactionRlsUid(c, uid1);
      const row = await c.query<{ state_hash: string; owner_uid: string }>(
        `SELECT state_hash, owner_uid FROM github_oauth_states WHERE state_hash = $1`,
        [expectedHash]
      );
      expect(row.rowCount).toBe(1);
      expect(row.rows[0]?.owner_uid).toBe(uid1);
      expect(row.rows[0]?.state_hash).not.toBe(state);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  });

  it('completes happy-path paginated OAuth callback without persisting or logging the OAuth token', async () => {
    const targetId = installIdBase + 20;
    const fillerBatch = Array.from({ length: 100 }, (_, i) => ({
      id: installIdBase + 500 + i,
      app_id: 999999,
      account: { id: 80000 + i, login: `other-${i}`, type: 'User' as const },
      permissions: { contents: 'read' },
      suspended_at: null,
    }));
    const targetInstall = {
      id: targetId,
      app_id: testAppId,
      account: { id: 77001, login: 'octo-dev', type: 'User' as const },
      permissions: { contents: 'write', pull_requests: 'write' },
      suspended_at: null,
    };
    oauthMock.totalInstallations = 101;
    oauthMock.installationsPages.set(1, fillerBatch);
    oauthMock.installationsPages.set(2, [targetInstall]);
    oauthMock.appInstallations.set(targetId, targetInstall);

    const infoSpy = vi.spyOn(logger, 'info');
    const warnSpy = vi.spyOn(logger, 'warn');

    const { state } = await startOAuth(`session-u1-${runId}`, {
      expectedInstallationId: targetId,
    });
    const cbRes = await callCallback(
      { code: 'valid-code-123', state, installation_id: String(targetId) },
      `session-u1-${runId}`
    );

    expect(cbRes.status).toBe(302);
    const loc = new URL(cbRes.headers.get('location')!);
    expect(loc.pathname).toBe('/github');
    expect(loc.searchParams.get('notice')).toBe('connected');
    expect(loc.searchParams.get('count')).toBe('1');
    expect(cbRes.headers.get('cache-control')).toContain('no-store');
    expect(loc.toString()).not.toContain(ephemeralUserToken);

    expect(oauthMock.userEndpointCalled).toBe(1);
    expect(oauthMock.installationsPagesRequested).toEqual([1, 2]);
    expect(oauthMock.lastTokenExchangeBody).toMatchObject({
      client_id: testClientId,
      client_secret: testClientSecret,
      code: 'valid-code-123',
      redirect_uri: `${appUrl}/api/github/callback`,
    });

    // Token must NOT appear in logs or database rows
    for (const call of [...infoSpy.mock.calls, ...warnSpy.mock.calls]) {
      expect(JSON.stringify(call)).not.toContain(ephemeralUserToken);
    }

    const c = await appPool.connect();
    try {
      await c.query('BEGIN');
      await setTransactionRlsUid(c, uid1);
      const saved = await c.query<{
        installation_id: string;
        verified_github_user_id: string;
        metadata_json: Record<string, unknown>;
      }>(
        `SELECT installation_id, verified_github_user_id, metadata_json
         FROM github_installations WHERE installation_id = $1`,
        [targetId]
      );
      expect(saved.rowCount).toBe(1);
      expect(Number(saved.rows[0]?.verified_github_user_id)).toBe(77001);
      expect(JSON.stringify(saved.rows[0]?.metadata_json)).not.toContain(ephemeralUserToken);
      await c.query('COMMIT');
    } finally {
      c.release();
    }

    // Replaying the exact same state MUST fail
    const replayRes = await callCallback({ code: 'valid-code-123', state }, `session-u1-${runId}`);
    expect(new URL(replayRes.headers.get('location')!).searchParams.get('error')).toBe(
      'oauth_invalid_state'
    );
  });

  it('rejects denied, missing-param, setup_action=request, lost-session, cross-UID, expired, and failed-exchange callbacks', async () => {
    // Lost session redirects safely to login
    const lostSession = await callCallback({ code: 'c', state: 's' });
    expect(lostSession.status).toBe(302);
    expect(new URL(lostSession.headers.get('location')!).pathname).toBe('/auth/login');

    // Explicit denial
    const denied = await callCallback({ error: 'access_denied' }, `session-u1-${runId}`);
    expect(new URL(denied.headers.get('location')!).searchParams.get('error')).toBe('oauth_denied');

    // setup_action=request leaves pending and never binds
    const reqAction = await callCallback(
      { setup_action: 'request', installation_id: String(installIdBase + 25) },
      `session-u1-${runId}`
    );
    expect(new URL(reqAction.headers.get('location')!).searchParams.get('notice')).toBe(
      'org_install_pending'
    );

    // Missing code or state
    const missingParams = await callCallback({ code: 'only-code' }, `session-u1-${runId}`);
    expect(new URL(missingParams.headers.get('location')!).searchParams.get('error')).toBe(
      'oauth_missing_params'
    );

    // Cross-UID state consumption rejected
    const { state: u1State } = await startOAuth(`session-u1-${runId}`);
    const crossUid = await callCallback({ code: 'c1', state: u1State }, `session-u2-${runId}`);
    expect(new URL(crossUid.headers.get('location')!).searchParams.get('error')).toBe(
      'oauth_invalid_state'
    );

    // Expired state rejected
    const { state: expState } = await startOAuth(`session-u1-${runId}`);
    const expHash = crypto.createHash('sha256').update(expState).digest('hex');
    const c = await appPool.connect();
    try {
      await c.query('BEGIN');
      await setTransactionRlsUid(c, uid1);
      await c.query(
        `UPDATE github_oauth_states SET expires_at = now() - interval '5 minutes' WHERE state_hash = $1`,
        [expHash]
      );
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const expiredRes = await callCallback({ code: 'c2', state: expState }, `session-u1-${runId}`);
    expect(new URL(expiredRes.headers.get('location')!).searchParams.get('error')).toBe(
      'oauth_invalid_state'
    );

    // Failed code exchange cannot bind an installation
    oauthMock.exchangeStatus = 401;
    oauthMock.exchangeBody = { error: 'bad_verification_code' };
    const { state: failExState } = await startOAuth(`session-u1-${runId}`);
    const failExRes = await callCallback(
      { code: 'bad-code', state: failExState },
      `session-u1-${runId}`
    );
    expect(new URL(failExRes.headers.get('location')!).searchParams.get('error')).toBe(
      'oauth_failed'
    );
  });

  it('enforces accessible list, app_id, account_id, suspended, org admin policy, and global claim conflict', async () => {
    // 1. Missing from accessible installations
    const missingId = installIdBase + 30;
    oauthMock.installationsPages.set(1, []);
    const s1 = await startOAuth(`session-u1-${runId}`, { expectedInstallationId: missingId });
    const r1 = await callCallback({ code: 'ok', state: s1.state }, `session-u1-${runId}`);
    expect(new URL(r1.headers.get('location')!).searchParams.get('error')).toBe(
      'installation_not_authorized'
    );

    // 2. Wrong app_id
    const wrongAppId = installIdBase + 31;
    oauthMock.installationsPages.set(1, [
      {
        id: wrongAppId,
        app_id: 111111,
        account: { id: 77001, login: 'octo-dev', type: 'User' },
        permissions: { contents: 'write' },
        suspended_at: null,
      },
    ]);
    const s2 = await startOAuth(`session-u1-${runId}`, { expectedInstallationId: wrongAppId });
    const r2 = await callCallback({ code: 'ok', state: s2.state }, `session-u1-${runId}`);
    expect(new URL(r2.headers.get('location')!).searchParams.get('error')).toBe(
      'installation_not_authorized'
    );

    // 3. Account ID mismatch between /user/installations and authoritative App JWT lookup
    const acctMismatchId = installIdBase + 32;
    oauthMock.installationsPages.set(1, [
      {
        id: acctMismatchId,
        app_id: testAppId,
        account: { id: 77001, login: 'octo-dev', type: 'User' },
        permissions: { contents: 'write' },
        suspended_at: null,
      },
    ]);
    oauthMock.appInstallations.set(acctMismatchId, {
      id: acctMismatchId,
      app_id: testAppId,
      account: { id: 99999, login: 'spoofed', type: 'User' },
      permissions: { contents: 'write' },
      suspended_at: null,
    });
    const s3 = await startOAuth(`session-u1-${runId}`, { expectedInstallationId: acctMismatchId });
    const r3 = await callCallback({ code: 'ok', state: s3.state }, `session-u1-${runId}`);
    expect(new URL(r3.headers.get('location')!).searchParams.get('error')).toBe(
      'no_eligible_installations'
    );

    // 4. Suspended installation rejected
    const suspId = installIdBase + 33;
    const suspInfo = {
      id: suspId,
      app_id: testAppId,
      account: { id: 77001, login: 'octo-dev', type: 'User' as const },
      permissions: { contents: 'write' },
      suspended_at: '2026-12-01T00:00:00Z',
    };
    oauthMock.installationsPages.set(1, [suspInfo]);
    oauthMock.appInstallations.set(suspId, suspInfo);
    const s4 = await startOAuth(`session-u1-${runId}`, { expectedInstallationId: suspId });
    const r4 = await callCallback({ code: 'ok', state: s4.state }, `session-u1-${runId}`);
    expect(new URL(r4.headers.get('location')!).searchParams.get('error')).toBe(
      'installation_suspended'
    );

    // 5. Organization non-admin rejected, active admin accepted
    const orgId = installIdBase + 34;
    const orgInfo = {
      id: orgId,
      app_id: testAppId,
      account: { id: 88001, login: 'acme-org', type: 'Organization' as const },
      permissions: { contents: 'write', pull_requests: 'write' },
      suspended_at: null,
    };
    oauthMock.installationsPages.set(1, [orgInfo]);
    oauthMock.appInstallations.set(orgId, orgInfo);
    oauthMock.orgMemberships.set('acme-org', { state: 'active', role: 'member' });

    const s5 = await startOAuth(`session-u1-${runId}`, { expectedInstallationId: orgId });
    const r5 = await callCallback({ code: 'ok', state: s5.state }, `session-u1-${runId}`);
    expect(new URL(r5.headers.get('location')!).searchParams.get('error')).toBe(
      'org_admin_required'
    );

    oauthMock.orgMemberships.set('acme-org', { state: 'active', role: 'admin' });
    const s6 = await startOAuth(`session-u1-${runId}`, { expectedInstallationId: orgId });
    const r6 = await callCallback({ code: 'ok', state: s6.state }, `session-u1-${runId}`);
    expect(new URL(r6.headers.get('location')!).searchParams.get('notice')).toBe('connected');

    // 6. Globally claimed installation rejected for second SitePilot user
    const claimedId = installIdBase + 35;
    await upsertGitHubInstallation(uid1, {
      installationId: claimedId,
      accountId: 77002,
      accountLogin: 'already-owned',
      accountType: 'User',
      verifiedGitHubUserId: 77002,
      appId: testAppId,
    });
    const claimedInfo = {
      id: claimedId,
      app_id: testAppId,
      account: { id: 77002, login: 'already-owned', type: 'User' as const },
      permissions: { contents: 'write', pull_requests: 'write' },
      suspended_at: null,
    };
    oauthMock.installationsPages.set(1, [claimedInfo]);
    oauthMock.appInstallations.set(claimedId, claimedInfo);
    const s7 = await startOAuth(`session-u2-${runId}`, { expectedInstallationId: claimedId });
    const r7 = await callCallback({ code: 'ok', state: s7.state }, `session-u2-${runId}`);
    expect(new URL(r7.headers.get('location')!).searchParams.get('error')).toBe(
      'installation_already_claimed'
    );
  });
});
