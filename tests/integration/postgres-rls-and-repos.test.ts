import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { Pool } from 'pg';
import { closeDbPool } from '@/lib/db/pool';
import { resetServerEnvCacheForTests } from '@/lib/config/env';
import {
  archiveProfile,
  bootstrapProfile,
  getProfile,
  updateProfileDisplayName,
} from '@/lib/db/repositories/profiles';
import {
  archiveSite,
  createSite,
  getSiteById,
  listSites,
} from '@/lib/db/repositories/sites';
import {
  consumeBurstRateLimitAtomic,
  getUsageSummary,
} from '@/lib/db/repositories/usage';
import {
  compareScans,
  completeScanWithResults,
  failScan,
  getScanReport,
  listSiteScans,
  markScanRunning,
  reserveScansAtomic,
} from '@/lib/db/repositories/scans';
import {
  approveProposal,
  createFixProposal,
  getFixProposalWithHistory,
  rejectProposal,
  reopenProposal,
  verifyApprovedProposalForExecution,
} from '@/lib/db/repositories/fixes';
import { setTransactionRlsUid } from '@/lib/db/guards';
import { getUtcDateString } from '@/lib/utils/numeric';

const DB_URL =
  process.env.DATABASE_URL ??
  'postgresql://sitepilot_app:local_dev_app_password_change_me@127.0.0.1:5432/sitepilot';

const hasDb = Boolean(process.env.RUN_PG_TESTS === 'true' || process.env.DATABASE_URL);

describe.skipIf(!hasDb)('PostgreSQL 18 Integration, RLS, Archival & Concurrency Suite', () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const uidA = `test-user-a-${runId}`;
  const uidB = `test-user-b-${runId}`;
  const uidArch = `test-user-arch-${runId}`;
  const today = getUtcDateString();
  let appPool: Pool;

  beforeAll(async () => {
    process.env.DATABASE_URL = DB_URL;
    process.env.DAILY_SCAN_QUOTA = '3';
    process.env.SCAN_BURST_LIMIT = '5';
    process.env.SCAN_BURST_WINDOW_SECONDS = '60';
    resetServerEnvCacheForTests();
    appPool = new Pool({ connectionString: DB_URL });
  });

  afterAll(async () => {
    await appPool.end();
    await closeDbPool();
  });

  it('enforces RLS deny-by-default and restricted runtime role (no DELETE on history)', async () => {
    await bootstrapProfile(uidA, { displayName: 'Alice Owner', email: 'alice@example.test' });
    await bootstrapProfile(uidB, { displayName: 'Bob Owner', email: 'bob@example.test' });

    // Preserve custom display name on idempotent re-bootstrap
    await updateProfileDisplayName(uidA, 'Alice Custom');
    const reboot = await bootstrapProfile(uidA, { displayName: 'Should Not Overwrite' });
    expect(reboot.displayName).toBe('Alice Custom');

    const siteA = await createSite(uidA, { name: 'Alice Site', url: `https://alice-${runId}.example` });

    // Without app.current_user_uid set, sitepilot_app sees zero rows!
    const rawClient = await appPool.connect();
    try {
      const hidden = await rawClient.query('SELECT id FROM sites WHERE id = $1', [siteA.id]);
      expect(hidden.rowCount).toBe(0);

      // Cross-user transaction sees zero rows of Alice
      await rawClient.query('BEGIN');
      await setTransactionRlsUid(rawClient, uidB);
      const cross = await rawClient.query('SELECT id FROM sites WHERE id = $1', [siteA.id]);
      expect(cross.rowCount).toBe(0);

      // Direct DELETE must fail due to least-privilege grants
      await expect(
        rawClient.query('DELETE FROM sites WHERE id = $1', [siteA.id])
      ).rejects.toMatchObject({ code: '42501' });
      await rawClient.query('ROLLBACK');
    } finally {
      rawClient.release();
    }

    // Repository cross-user lookup returns null
    const bobRead = await getSiteById(uidB, siteA.id);
    expect(bobRead).toBeNull();
  });

  it('enforces soft archival, 409 SITE_ARCHIVED on re-add, and preserves historical reads', async () => {
    const url = `https://archive-${runId}.example`;
    const site = await createSite(uidA, { name: 'Archive Me', url });

    // Reserve + run + complete a scan before archiving
    const res = await reserveScansAtomic(uidA, {
      siteId: site.id,
      submittedUrl: `${url}/home`,
      devices: ['mobile'],
      dailyQuotaLimit: 10,
      periodDate: today,
    });
    const scanId = res.scans[0]!.id;
    await markScanRunning(uidA, scanId);
    await completeScanWithResults(uidA, scanId, {
      metadata: {
        schemaVersion: 1,
        sourceEngine: 'test-engine',
        requestedUrl: `${url}/home`,
        finalUrl: `${url}/home`,
        fetchedAt: new Date().toISOString(),
        labMetrics: { 'largest-contentful-paint': { value: 2500, unit: 'millisecond' } },
        fieldMetrics: {},
        limitations: ['test'],
        categorySummaries: { performance: { score: 80, auditCount: 1 } },
      },
      results: [
        {
          category: 'performance',
          score: 80,
          scoreSource: 'lighthouse_lab',
          scoreMode: 'lab',
          metricsJson: {},
          rawSummaryJson: {},
        },
      ],
      findings: [
        {
          category: 'performance',
          sourceEngine: 'test-engine',
          ruleId: 'lcp-slow',
          title: 'Slow LCP',
          description: 'LCP exceeded target.',
          severity: 'high',
          priority: 2,
          priorityReason: 'Metric threshold',
          evidenceJson: { lcpMs: 2500 },
          affectedUrl: `${url}/home`,
          affectedElement: 'img.hero',
          metricValue: 2500,
          metricUnit: 'ms',
          recommendedAction: 'Preload hero image.',
        },
      ],
    });

    // Archive the site
    await archiveSite(uidA, site.id);

    // Active site listing excludes archived site
    const activeList = await listSites(uidA, { includeArchived: false });
    expect(activeList.some((s) => s.id === site.id)).toBe(false);

    // Re-adding archived canonical URL returns 409 SITE_ARCHIVED
    await expect(createSite(uidA, { name: 'Re-add', url })).rejects.toMatchObject({
      statusCode: 409,
      code: 'SITE_ARCHIVED',
    });

    // New scans on archived site are rejected
    await expect(
      reserveScansAtomic(uidA, {
        siteId: site.id,
        submittedUrl: `${url}/about`,
        devices: ['desktop'],
        dailyQuotaLimit: 10,
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'SITE_ARCHIVED' });

    // Active owner CAN still read historical scans & report!
    const history = await listSiteScans(uidA, site.id);
    expect(history.length).toBe(1);
    const report = await getScanReport(uidA, scanId);
    expect(report?.results[0]?.score).toBe(80);
    expect(report?.findings[0]?.metricValue).toBe(2500);
  });

  it('enforces all-or-nothing atomic both-device quota reservation under concurrency', async () => {
    const concUid = `test-conc-${runId}`;
    await bootstrapProfile(concUid, { displayName: 'Conc User' });
    const site = await createSite(concUid, {
      name: 'Conc Site',
      url: `https://conc-${runId}.example`,
    });

    // Reserve 2 of 3 credits
    const first = await reserveScansAtomic(concUid, {
      siteId: site.id,
      submittedUrl: `https://conc-${runId}.example/`,
      devices: ['mobile', 'desktop'],
      dailyQuotaLimit: 3,
      periodDate: today,
    });
    expect(first.scans).toHaveLength(2);
    expect(first.quotaRemaining).toBe(1);

    // Now only 1 credit remains; requesting BOTH (2 credits) must reject completely!
    await expect(
      reserveScansAtomic(concUid, {
        siteId: site.id,
        submittedUrl: `https://conc-${runId}.example/about`,
        devices: ['mobile', 'desktop'],
        dailyQuotaLimit: 3,
        periodDate: today,
      })
    ).rejects.toMatchObject({ statusCode: 429, code: 'SCAN_QUOTA_EXCEEDED' });

    // Verify usage stayed at 2 and no partial scan rows were inserted
    const usage = await getUsageSummary(concUid, today);
    expect(usage.scanCount).toBe(2);
    const scansAfter = await listSiteScans(concUid, site.id);
    expect(scansAfter).toHaveLength(2);

    // Two concurrent 1-credit requests race for the last 1 credit: exactly 1 succeeds!
    const raceResults = await Promise.allSettled([
      reserveScansAtomic(concUid, {
        siteId: site.id,
        submittedUrl: `https://conc-${runId}.example/a`,
        devices: ['mobile'],
        dailyQuotaLimit: 3,
        periodDate: today,
      }),
      reserveScansAtomic(concUid, {
        siteId: site.id,
        submittedUrl: `https://conc-${runId}.example/b`,
        devices: ['desktop'],
        dailyQuotaLimit: 3,
        periodDate: today,
      }),
    ]);
    expect(raceResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(raceResults.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('enforces distributed PostgreSQL burst limiter (5 per 60s)', async () => {
    const burstUid = `test-burst-${runId}`;
    await bootstrapProfile(burstUid, { displayName: 'Burst User' });
    const now = new Date('2026-12-29T12:00:10.000Z');
    const results = await Promise.all(
      Array.from({ length: 7 }, () =>
        consumeBurstRateLimitAtomic(burstUid, 'scan_create', {
          limit: 5,
          windowSeconds: 60,
          now,
        })
      )
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.filter((r) => !r.allowed)).toHaveLength(2);
  });

  it('allows finalizing previously reserved scans after profile archival and blocks normal reads', async () => {
    await bootstrapProfile(uidArch, { displayName: 'Arch User' });
    const site = await createSite(uidArch, {
      name: 'Pre-Archive Site',
      url: `https://prearch-${runId}.example`,
    });
    const res = await reserveScansAtomic(uidArch, {
      siteId: site.id,
      submittedUrl: `https://prearch-${runId}.example/`,
      devices: ['mobile'],
      dailyQuotaLimit: 3,
      periodDate: today,
    });
    const scanId = res.scans[0]!.id;

    // Archive user while scan is queued/running
    await archiveProfile(uidArch);

    // Ordinary user reads MUST now fail with 403 PROFILE_ARCHIVED
    await expect(getProfile(uidArch)).rejects.toMatchObject({ statusCode: 403, code: 'PROFILE_ARCHIVED' });
    await expect(listSites(uidArch)).rejects.toMatchObject({ statusCode: 403, code: 'PROFILE_ARCHIVED' });
    await expect(getScanReport(uidArch, scanId)).rejects.toMatchObject({ statusCode: 403, code: 'PROFILE_ARCHIVED' });

    // Internal finalization of already-reserved scan MUST STILL SUCCEED!
    const running = await markScanRunning(uidArch, scanId);
    expect(running.status).toBe('running');
    const failed = await failScan(uidArch, scanId, 'TEST_TIMEOUT', 'Simulated timeout');
    expect(failed.status).toBe('failed');

    // Terminal state overwrite MUST be rejected!
    await expect(
      failScan(uidArch, scanId, 'DOUBLE_FAIL', 'Should fail')
    ).rejects.toMatchObject({ statusCode: 409, code: 'INVALID_SCAN_TRANSITION' });
  });

  it('protects fix proposal approval concurrency and blocks unapproved execution', async () => {
    const fixUid = `test-fix-${runId}`;
    await bootstrapProfile(fixUid, { displayName: 'Fix Reviewer' });
    const site = await createSite(fixUid, {
      name: 'Fix Site',
      url: `https://fix-${runId}.example`,
    });
    const r = await reserveScansAtomic(fixUid, {
      siteId: site.id,
      submittedUrl: `https://fix-${runId}.example/`,
      devices: ['mobile'],
      dailyQuotaLimit: 5,
    });
    const scanId = r.scans[0]!.id;
    await markScanRunning(fixUid, scanId);
    const done = await completeScanWithResults(fixUid, scanId, {
      metadata: {
        schemaVersion: 1,
        sourceEngine: 'test',
        requestedUrl: `https://fix-${runId}.example/`,
        finalUrl: `https://fix-${runId}.example/`,
        fetchedAt: new Date().toISOString(),
        labMetrics: {},
        fieldMetrics: {},
        limitations: [],
        categorySummaries: { seo: { score: 60, auditCount: 1 } },
      },
      results: [
        { category: 'seo', score: 60, scoreSource: 'lab', scoreMode: 'lab', metricsJson: {}, rawSummaryJson: {} },
      ],
      findings: [
        {
          category: 'seo',
          sourceEngine: 'test',
          ruleId: 'meta-description',
          title: 'Missing meta',
          description: 'Add meta description.',
          severity: 'medium',
          priority: 3,
          priorityReason: 'SEO',
          evidenceJson: {},
          affectedUrl: `https://fix-${runId}.example/`,
          recommendedAction: 'Add meta description tag.',
        },
      ],
    });
    const findingId = done.findings[0]!.id;

    const proposal = await createFixProposal(fixUid, {
      findingId,
      title: 'Add meta description',
      problem: 'Missing meta description.',
      proposedChange: 'Add description in layout metadata.',
      expectedBenefit: 'Better search snippet clarity.',
      risks: 'Low risk.',
      validationPlan: 'Rescan SEO.',
      initialStatus: 'PENDING_APPROVAL',
    });

    // Unapproved execution MUST fail
    await expect(verifyApprovedProposalForExecution(fixUid, proposal.id)).rejects.toMatchObject({
      statusCode: 403,
      code: 'APPROVAL_REQUIRED',
    });

    // Concurrent approve + reject race: DB locking serializes transitions into one legal final ordering
    const race = await Promise.allSettled([
      approveProposal(fixUid, proposal.id, { expectedContentHash: proposal.contentHash }),
      rejectProposal(fixUid, proposal.id, { comments: 'Concurrent reject' }),
    ]);
    const raceHistory = await getFixProposalWithHistory(fixUid, proposal.id);
    expect(raceHistory).not.toBeNull();
    // Either approve won first then reject revoked it (REJECTED, both fulfilled),
    // or reject won first and approve failed illegally (REJECTED, approve rejected),
    // or approve won after check (APPROVED — impossible if reject already committed).
    expect(raceHistory!.proposal.status).toMatch(/^(APPROVED|REJECTED)$/);
    expect(race.filter((x) => x.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    const orderedDecisions = raceHistory!.reviews.map((rv) => rv.decision);
    if (raceHistory!.proposal.status === 'APPROVED') {
      expect(orderedDecisions).toContain('APPROVED');
      // Re-confirm text-only approved proposal cannot execute on GitHub
      await expect(verifyApprovedProposalForExecution(fixUid, proposal.id)).rejects.toMatchObject({
        statusCode: 400,
        code: 'MISSING_UNIFIED_DIFF',
      });
      await rejectProposal(fixUid, proposal.id, { comments: 'Need tweak' });
    } else {
      // Rejected proposal MUST NOT be allowed to execute
      await expect(verifyApprovedProposalForExecution(fixUid, proposal.id)).rejects.toMatchObject({
        statusCode: 403,
      });
    }

    // Reopen from REJECTED creates version 2
    const reopened = await reopenProposal(fixUid, proposal.id);
    expect(reopened.proposal.version).toBe(2);

    const history = await getFixProposalWithHistory(fixUid, proposal.id);
    expect(history?.reviews.length).toBeGreaterThanOrEqual(3);

    // Compare scan against second scan on same site
    const r2 = await reserveScansAtomic(fixUid, {
      siteId: site.id,
      submittedUrl: `https://fix-${runId}.example/`,
      devices: ['mobile'],
      dailyQuotaLimit: 5,
    });
    const scan2 = r2.scans[0]!.id;
    await markScanRunning(fixUid, scan2);
    await completeScanWithResults(fixUid, scan2, {
      metadata: {
        schemaVersion: 1,
        sourceEngine: 'test',
        requestedUrl: `https://fix-${runId}.example/`,
        finalUrl: `https://fix-${runId}.example/`,
        fetchedAt: new Date().toISOString(),
        labMetrics: {},
        fieldMetrics: {},
        limitations: [],
        categorySummaries: { seo: { score: 95, auditCount: 1 } },
      },
      results: [
        { category: 'seo', score: 95, scoreSource: 'lab', scoreMode: 'lab', metricsJson: {}, rawSummaryJson: {} },
      ],
      findings: [],
    });
    const cmp = await compareScans(fixUid, scanId, scan2);
    expect(cmp.categoryDeltas.find((d) => d.category === 'seo')?.delta).toBe(35);
    expect(cmp.resolvedFindings).toHaveLength(1);
    expect(cmp.note).toContain('does not by itself prove');
  });
});
