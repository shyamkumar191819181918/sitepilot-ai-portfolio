import { expect, test } from '@playwright/test';
import crypto from 'node:crypto';
import { Pool } from 'pg';

const authE2eEnabled = process.env.PLAYWRIGHT_AUTH_E2E === 'true';
const DB_URL =
  process.env.DATABASE_URL ??
  'postgresql://sitepilot_app:local_dev_app_password_change_me@127.0.0.1:5432/sitepilot';

/**
 * Authenticated end-to-end journey powered by the Firebase Auth Emulator,
 * standalone Next.js server, and isolated PostgreSQL 18 database (restricted
 * `sitepilot_app` role only — never superuser, never weakens auth/CSRF/RLS).
 */
test.describe('Authenticated SitePilot Workflows (Emulator)', () => {
  test.skip(
    !authE2eEnabled,
    'Requires Firebase Auth Emulator + PG18 test environment (PLAYWRIGHT_AUTH_E2E=true).'
  );

  test('full authenticated lifecycle, CSRF-checked 405, /github/setup, proposal state machine, archival, and ?next= redirect', async ({
    page,
  }) => {
    const email = `e2e-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.test`;
    const password = 'E2eStrongPassword!123';
    const pool = new Pool({ connectionString: DB_URL });

    try {
      // 1. Signup via UI (real Firebase Auth Emulator)
      await page.goto('/auth/signup');
      await page.getByLabel(/Full name/i).fill('E2E Hardening User');
      await page.getByLabel(/Email address/i).fill(email);
      await page.getByLabel(/Password/i).fill(password);
      await page.getByRole('button', { name: /Create account/i }).click();
      await page.waitForURL('**/dashboard', { timeout: 20000 });

      // 2. Session restore on reload & fetch CSRF token
      await page.reload();
      await expect(page).toHaveURL(/\/dashboard/);

      const sessionRes = await page.request.get('/api/auth/session');
      expect(sessionRes.ok()).toBe(true);
      const sessionData = (await sessionRes.json()) as {
        authenticated: boolean;
        profile: { uid: string };
        csrfToken: string;
      };
      expect(sessionData.authenticated).toBe(true);
      const uid = sessionData.profile.uid;
      const getCsrfHeaders = async () => {
        const cookies = await page.context().cookies();
        const csrfCookie = cookies.find((c) => c.name === 'sitepilot_csrf');
        return {
          ...(csrfCookie ? { 'x-csrf-token': csrfCookie.value } : {}),
          origin: 'http://127.0.0.1:3000',
        };
      };

      // 3. Direct unverified installation-ID binding WITH valid CSRF token MUST return 405
      const directBind = await page.request.post('/api/github/installations', {
        headers: await getCsrfHeaders(),
        data: { installationId: 12345678 },
      });
      expect(directBind.status()).toBe(405);
      const directBody = (await directBind.json()) as { error: { code: string } };
      expect(directBody.error.code).toBe('DIRECT_INSTALLATION_BIND_DISABLED');

      // 4. Verify /github and dedicated /github/setup pages (untrusted candidate hint + pending org notice)
      await page.goto('/github');
      await expect(page.getByRole('button', { name: /Connect GitHub Account/i })).toBeVisible();
      await expect(page.locator('#install-id')).toHaveCount(0);

      await page.goto('/github/setup?installation_id=999999&setup_action=install');
      await expect(page.getByText(/not yet trusted/i)).toBeVisible();
      await expect(page.getByRole('button', { name: /Connect GitHub account/i })).toBeVisible();

      await page.goto('/github/setup?installation_id=999999&setup_action=request');
      await expect(page.getByText(/Awaiting organization owner approval/i)).toBeVisible();

      // 5. Site creation via authenticated API (with live CSRF cookie + Origin)
      const siteUrl = `https://e2e-${Date.now()}.example`;
      const siteRes = await page.request.post('/api/sites', {
        headers: await getCsrfHeaders(),
        data: { name: 'E2E Portfolio Site', url: siteUrl },
      });
      expect([200, 201]).toContain(siteRes.status());
      const siteId = ((await siteRes.json()) as { site: { id: string } }).site.id;

      // 6. Seed a completed scan & finding under restricted sitepilot_app role + RLS
      //    (no mock audit code added to production src/!)
      let scanId = '';
      let findingId = '';
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.current_user_uid', $1, true)`, [uid]);
        const sRes = await client.query<{ id: string }>(
          `INSERT INTO scans (site_id, owner_uid, submitted_url, device_profile, status, scanner_version, started_at, completed_at, raw_metadata)
           VALUES ($1, $2, $3, 'mobile', 'completed', 'e2e-fixture-v1', now(), now(), '{"schemaVersion":1,"sourceEngine":"e2e_fixture"}'::jsonb)
           RETURNING id`,
          [siteId, uid, siteUrl]
        );
        scanId = sRes.rows[0]!.id;
        await client.query(
          `INSERT INTO scan_results (scan_id, owner_uid, category, score, score_source, score_mode, metrics_json, raw_summary_json)
           VALUES ($1, $2, 'performance', 78, 'e2e_fixture', 'lab', '{}'::jsonb, '{}'::jsonb)`,
          [scanId, uid]
        );
        const fRes = await client.query<{ id: string }>(
          `INSERT INTO findings (
             scan_id, owner_uid, category, source_engine, rule_id, title, description,
             severity, priority, priority_reason, evidence_json, affected_url, recommended_action, fingerprint
           )
           VALUES ($1, $2, 'performance', 'e2e_fixture', 'largest-contentful-paint', 'Optimize hero image',
                   'LCP exceeded target.', 'high', 2, 'Metric threshold', '{}'::jsonb, $3, 'Preload hero image.', $4)
           RETURNING id`,
          [scanId, uid, siteUrl, crypto.randomBytes(32).toString('hex')]
        );
        findingId = fRes.rows[0]!.id;
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }

      // 7. Scan history, report detail, and finding detail
      const historyRes = await page.request.get(`/api/sites/${siteId}/scans`);
      expect(historyRes.ok()).toBe(true);
      expect(((await historyRes.json()) as { scans: Array<{ id: string }> }).scans[0]?.id).toBe(scanId);

      await page.goto(`/scans/${scanId}`);
      await expect(page.getByText(/Optimize hero image/i)).toBeVisible();

      await page.goto(`/findings/${findingId}`);
      await expect(page.getByRole('heading', { name: /Optimize hero image/i })).toBeVisible();

      // 8. Fix proposal lifecycle: create -> reject -> reopen (v2) -> approve -> revoke -> exec blocked
      const createFixRes = await page.request.post(`/api/findings/${findingId}/fix`, {
        headers: await getCsrfHeaders(),
        data: { title: 'Preload hero LCP image' },
      });
      expect(createFixRes.status()).toBe(201);
      const fixCreated = (await createFixRes.json()) as {
        proposal: { id: string; version: number; contentHash: string };
      };
      const propId = fixCreated.proposal.id;

      const rejectRes = await page.request.post(`/api/fixes/${propId}/reject`, {
        headers: await getCsrfHeaders(),
        data: { comments: 'Needs revision', expectedContentHash: fixCreated.proposal.contentHash },
      });
      expect(rejectRes.ok()).toBe(true);

      const reopenRes = await page.request.post(`/api/fixes/${propId}/reopen`, {
        headers: await getCsrfHeaders(),
        data: { comments: 'Ready to re-review' },
      });
      expect(reopenRes.ok()).toBe(true);
      const reopened = (await reopenRes.json()) as { proposal: { version: number; contentHash: string } };
      expect(reopened.proposal.version).toBe(2);

      const approveRes = await page.request.post(`/api/fixes/${propId}/approve`, {
        headers: await getCsrfHeaders(),
        data: { comments: 'Looks good', expectedContentHash: reopened.proposal.contentHash },
      });
      expect(approveRes.ok()).toBe(true);

      const revokeRes = await page.request.post(`/api/fixes/${propId}/reject`, {
        headers: await getCsrfHeaders(),
        data: { comments: 'Revoking approval', expectedContentHash: reopened.proposal.contentHash },
      });
      expect(revokeRes.ok()).toBe(true);

      const revokedExecRes = await page.request.post(`/api/fixes/${propId}/execute`, {
        headers: await getCsrfHeaders(),
        data: { repositoryId: '11111111-1111-4111-8111-111111111111' },
      });
      expect(revokedExecRes.status()).toBe(403);

      await page.goto(`/fixes/${propId}`);
      await expect(page.getByText(/Preload hero LCP image/i)).toBeVisible();

      // 9. Site archival reserves URL (409) while preserving historical scan reads
      const archiveRes = await page.request.delete(`/api/sites/${siteId}`, { headers: await getCsrfHeaders() });
      expect(archiveRes.ok()).toBe(true);

      const readdRes = await page.request.post('/api/sites', {
        headers: await getCsrfHeaders(),
        data: { name: 'Re-add', url: siteUrl },
      });
      expect(readdRes.status()).toBe(409);

      const archivedHistoryRes = await page.request.get(`/api/sites/${siteId}/scans`);
      expect(archivedHistoryRes.ok()).toBe(true);

      // 10. Logout -> 401 -> login honoring safe ?next=/github
      await page.request.delete('/api/auth/session', { headers: await getCsrfHeaders() });
      const afterLogout = await page.request.get('/api/sites');
      expect(afterLogout.status()).toBe(401);

      await page.goto('/auth/login?next=/github');
      await page.getByLabel(/Email address/i).fill(email);
      await page.getByLabel(/Password/i).fill(password);
      await page.getByRole('button', { name: /Sign in/i }).click();
      await page.waitForURL('**/github', { timeout: 20000 });

      // Logout again & verify unsafe open-redirect ?next= falls back to /dashboard
      await page.request.delete('/api/auth/session', { headers: await getCsrfHeaders() });
      await page.goto('/auth/login?next=https://evil.example/phish');
      await page.getByLabel(/Email address/i).fill(email);
      await page.getByLabel(/Password/i).fill(password);
      await page.getByRole('button', { name: /Sign in/i }).click();
      await page.waitForURL('**/dashboard', { timeout: 20000 });
    } finally {
      await pool.end();
    }
  });
});
