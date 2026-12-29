import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  AuditCategory,
  DeviceProfile,
  Finding,
  Scan,
  ScanComparison,
  ScanMetadataV1,
  ScanReport,
  ScanResult,
  ScanStatus,
  Severity,
} from '@/types/domain';
import {
  assertActiveProfile,
  assertClientRlsIdentity,
  assertValidUuid,
  withVerifiedUserTransaction,
} from '@/lib/db/guards';
import { consumeDailyQuotaAtomic } from '@/lib/db/repositories/usage';
import { mapSiteRow } from '@/lib/db/repositories/sites';
import { assertSameOrigin } from '@/lib/security/url-guard';
import { AppError } from '@/lib/utils/errors';
import { parseFiniteNumber } from '@/lib/utils/numeric';
import { getServerEnv } from '@/lib/config/env';

interface ScanRow {
  id: string;
  site_id: string;
  owner_uid: string;
  submitted_url: string;
  device_profile: DeviceProfile;
  status: ScanStatus;
  scanner_version: string;
  rescan_of_scan_id: string | null;
  idempotency_key: string | null;
  started_at: Date | null;
  completed_at: Date | null;
  failure_code: string | null;
  safe_failure_message: string | null;
  raw_metadata: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

interface ScanResultRow {
  id: string;
  scan_id: string;
  owner_uid: string;
  category: AuditCategory;
  score: string | number | null;
  score_source: string;
  score_mode: 'lab' | 'field' | 'hybrid';
  metrics_json: Record<string, unknown>;
  raw_summary_json: Record<string, unknown>;
  created_at: Date;
}

interface FindingRow {
  id: string;
  scan_id: string;
  owner_uid: string;
  category: AuditCategory;
  source_engine: string;
  rule_id: string;
  title: string;
  description: string;
  severity: Severity;
  priority: number;
  priority_reason: string;
  evidence_json: Record<string, unknown>;
  affected_url: string;
  affected_element: string | null;
  metric_value: string | number | null;
  metric_unit: string | null;
  documentation_url: string | null;
  recommended_action: string;
  fingerprint: string;
  created_at: Date;
}

export function computeFindingFingerprint(input: {
  category: AuditCategory;
  sourceEngine: string;
  ruleId: string;
  affectedUrl: string;
  affectedElement?: string | null;
}): string {
  const canonical = [
    input.category,
    input.sourceEngine,
    input.ruleId,
    input.affectedUrl,
    input.affectedElement ?? '',
  ].join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function mapScanRow(row: ScanRow): Scan {
  return {
    id: row.id,
    siteId: row.site_id,
    ownerUid: row.owner_uid,
    submittedUrl: row.submitted_url,
    deviceProfile: row.device_profile,
    status: row.status,
    scannerVersion: row.scanner_version,
    rescanOfScanId: row.rescan_of_scan_id,
    idempotencyKey: row.idempotency_key,
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    failureCode: row.failure_code,
    safeFailureMessage: row.safe_failure_message,
    rawMetadata: row.raw_metadata ?? {},
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapScanResultRow(row: ScanResultRow): ScanResult {
  return {
    id: row.id,
    scanId: row.scan_id,
    ownerUid: row.owner_uid,
    category: row.category,
    score: parseFiniteNumber(row.score, 'scan_results.score'),
    scoreSource: row.score_source,
    scoreMode: row.score_mode,
    metricsJson: row.metrics_json ?? {},
    rawSummaryJson: row.raw_summary_json ?? {},
    createdAt: row.created_at.toISOString(),
  };
}

export function mapFindingRow(row: FindingRow): Finding {
  return {
    id: row.id,
    scanId: row.scan_id,
    ownerUid: row.owner_uid,
    category: row.category,
    sourceEngine: row.source_engine,
    ruleId: row.rule_id,
    title: row.title,
    description: row.description,
    severity: row.severity,
    priority: row.priority,
    priorityReason: row.priority_reason,
    evidenceJson: row.evidence_json ?? {},
    affectedUrl: row.affected_url,
    affectedElement: row.affected_element,
    metricValue: parseFiniteNumber(row.metric_value, 'findings.metric_value'),
    metricUnit: row.metric_unit,
    documentationUrl: row.documentation_url,
    recommendedAction: row.recommended_action,
    fingerprint: row.fingerprint,
    createdAt: row.created_at.toISOString(),
  };
}

export function countSeverities(findings: Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  for (const f of findings) {
    counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  }
  return counts;
}

export interface NewScanResultInput {
  category: AuditCategory;
  score: number | null;
  scoreSource: string;
  scoreMode: 'lab' | 'field' | 'hybrid';
  metricsJson: Record<string, unknown>;
  rawSummaryJson: Record<string, unknown>;
}

export interface NewFindingInput {
  category: AuditCategory;
  sourceEngine: string;
  ruleId: string;
  title: string;
  description: string;
  severity: Severity;
  priority: number;
  priorityReason: string;
  evidenceJson: Record<string, unknown>;
  affectedUrl: string;
  affectedElement?: string | null;
  metricValue?: number | null;
  metricUnit?: string | null;
  documentationUrl?: string | null;
  recommendedAction: string;
}

/**
 * Atomic scan reservation strictly honoring lock ordering:
 *   profiles -> sites -> usage_limits -> scans
 *
 * All-or-nothing for both-device selection.
 * Never performs DNS or external HTTP calls inside this transaction.
 */
export async function reserveScansAtomic(
  uid: string,
  input: {
    siteId: string;
    submittedUrl: string;
    devices: DeviceProfile[];
    scannerVersion?: string;
    rescanOfScanId?: string | null;
    idempotencyKey?: string | null;
    dailyQuotaLimit?: number;
    periodDate?: string;
  },
  client?: PoolClient
): Promise<{ scans: Scan[]; quotaUsed: number; quotaLimit: number; quotaRemaining: number }> {
  const validSiteId = assertValidUuid(input.siteId, 'siteId');
  const validRescanId = input.rescanOfScanId
    ? assertValidUuid(input.rescanOfScanId, 'rescanOfScanId')
    : null;

  const uniqueDevices = Array.from(new Set(input.devices));
  if (uniqueDevices.length === 0 || uniqueDevices.length > 2) {
    throw new AppError(400, 'INVALID_DEVICES', 'Select mobile, desktop, or both devices.');
  }

  const env = getServerEnv();
  const limit = input.dailyQuotaLimit ?? env.DAILY_SCAN_QUOTA;
  const scannerVersion = input.scannerVersion ?? 'pagespeed-v5';

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      // 1. Lock active profile FOR SHARE
      await assertActiveProfile(tx, verifiedUid, { forShare: true });

      // 2. Lock owned site FOR SHARE
      const siteRes = await tx.query<{
        id: string;
        canonical_origin: string;
        archived_at: Date | null;
      }>(
        `SELECT id, canonical_origin, archived_at
         FROM sites
         WHERE id = $1 AND owner_uid = $2
         FOR SHARE`,
        [validSiteId, verifiedUid]
      );
      const site = siteRes.rows[0];
      if (!site) {
        throw new AppError(404, 'SITE_NOT_FOUND', 'Website not found.');
      }
      if (site.archived_at !== null) {
        throw new AppError(
          409,
          'SITE_ARCHIVED',
          'New scans cannot be started on an archived website.'
        );
      }

      // 3. Enforce same-origin policy against current stored canonical origin
      assertSameOrigin(input.submittedUrl, site.canonical_origin);

      // 4. Reserve all requested credits atomically (usage_limits)
      const quota = await consumeDailyQuotaAtomic(tx, verifiedUid, 'scan', {
        amount: uniqueDevices.length,
        limit,
        periodDate: input.periodDate,
      });

      // 5. Insert every requested queued scan
      const insertedScans: Scan[] = [];
      for (const device of uniqueDevices) {
        const key = input.idempotencyKey
          ? `${input.idempotencyKey.slice(0, 118)}:${device}`
          : null;
        const scanRes = await tx.query<ScanRow>(
          `INSERT INTO scans (
             site_id, owner_uid, submitted_url, device_profile, status,
             scanner_version, rescan_of_scan_id, idempotency_key
           )
           VALUES ($1, $2, $3, $4, 'queued', $5, $6, $7)
           RETURNING *`,
          [
            validSiteId,
            verifiedUid,
            input.submittedUrl,
            device,
            scannerVersion,
            validRescanId,
            key,
          ]
        );
        insertedScans.push(mapScanRow(scanRes.rows[0]!));
      }

      return {
        scans: insertedScans,
        quotaUsed: quota.used,
        quotaLimit: quota.limit,
        quotaRemaining: quota.remaining,
      };
    },
    { client }
  );
}

/**
 * Transitions queued -> running.
 * Intentionally does NOT require profile to remain active so already-reserved
 * scans can finish safely after account archival.
 */
export async function markScanRunning(
  uid: string,
  scanId: string,
  client?: PoolClient
): Promise<Scan> {
  const validScanId = assertValidUuid(scanId, 'scanId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertClientRlsIdentity(tx, verifiedUid);

      const lockRes = await tx.query<ScanRow>(
        `SELECT * FROM scans WHERE id = $1 AND owner_uid = $2 FOR UPDATE`,
        [validScanId, verifiedUid]
      );
      const current = lockRes.rows[0];
      if (!current) {
        throw new AppError(404, 'SCAN_NOT_FOUND', 'Scan not found.');
      }
      if (current.status !== 'queued') {
        throw new AppError(
          409,
          'INVALID_SCAN_TRANSITION',
          `Cannot transition scan from ${current.status} to running.`
        );
      }

      const updated = await tx.query<ScanRow>(
        `UPDATE scans
         SET status = 'running', started_at = now()
         WHERE id = $1 AND owner_uid = $2 AND status = 'queued'
         RETURNING *`,
        [validScanId, verifiedUid]
      );
      return mapScanRow(updated.rows[0]!);
    },
    { client }
  );
}

/**
 * Transitions running -> completed and persists results, findings, and versioned metadata atomically.
 * Intentionally permits finalization even if the owner's profile was archived mid-scan.
 */
export async function completeScanWithResults(
  uid: string,
  scanId: string,
  payload: {
    metadata: ScanMetadataV1;
    results: NewScanResultInput[];
    findings: NewFindingInput[];
  },
  client?: PoolClient
): Promise<{ scan: Scan; results: ScanResult[]; findings: Finding[] }> {
  const validScanId = assertValidUuid(scanId, 'scanId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertClientRlsIdentity(tx, verifiedUid);

      const lockRes = await tx.query<ScanRow>(
        `SELECT * FROM scans WHERE id = $1 AND owner_uid = $2 FOR UPDATE`,
        [validScanId, verifiedUid]
      );
      const current = lockRes.rows[0];
      if (!current) {
        throw new AppError(404, 'SCAN_NOT_FOUND', 'Scan not found.');
      }
      if (current.status !== 'running') {
        throw new AppError(
          409,
          'INVALID_SCAN_TRANSITION',
          `Cannot complete scan from status ${current.status}.`
        );
      }

      const scanRes = await tx.query<ScanRow>(
        `UPDATE scans
         SET status = 'completed',
             completed_at = now(),
             raw_metadata = $3::jsonb,
             failure_code = NULL,
             safe_failure_message = NULL
         WHERE id = $1 AND owner_uid = $2 AND status = 'running'
         RETURNING *`,
        [validScanId, verifiedUid, JSON.stringify(payload.metadata)]
      );

      const savedResults: ScanResult[] = [];
      for (const r of payload.results) {
        if (r.score !== null && (!Number.isFinite(r.score) || r.score < 0 || r.score > 100)) {
          throw new AppError(400, 'INVALID_SCORE', 'Category score must be between 0 and 100.');
        }
        const res = await tx.query<ScanResultRow>(
          `INSERT INTO scan_results (
             scan_id, owner_uid, category, score, score_source, score_mode,
             metrics_json, raw_summary_json
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
           RETURNING *`,
          [
            validScanId,
            verifiedUid,
            r.category,
            r.score,
            r.scoreSource,
            r.scoreMode,
            JSON.stringify(r.metricsJson),
            JSON.stringify(r.rawSummaryJson),
          ]
        );
        savedResults.push(mapScanResultRow(res.rows[0]!));
      }

      const savedFindings: Finding[] = [];
      const seenFingerprints = new Set<string>();
      for (const f of payload.findings) {
        const fingerprint = computeFindingFingerprint({
          category: f.category,
          sourceEngine: f.sourceEngine,
          ruleId: f.ruleId,
          affectedUrl: f.affectedUrl,
          affectedElement: f.affectedElement,
        });
        if (seenFingerprints.has(fingerprint)) continue;
        seenFingerprints.add(fingerprint);

        const metricVal =
          f.metricValue === null || f.metricValue === undefined
            ? null
            : Number.isFinite(f.metricValue)
              ? f.metricValue
              : null;

        const res = await tx.query<FindingRow>(
          `INSERT INTO findings (
             scan_id, owner_uid, category, source_engine, rule_id, title,
             description, severity, priority, priority_reason, evidence_json,
             affected_url, affected_element, metric_value, metric_unit,
             documentation_url, recommended_action, fingerprint
           )
           VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11::jsonb,
             $12, $13, $14, $15,
             $16, $17, $18
           )
           ON CONFLICT (scan_id, fingerprint) DO NOTHING
           RETURNING *`,
          [
            validScanId,
            verifiedUid,
            f.category,
            f.sourceEngine.slice(0, 64),
            f.ruleId.slice(0, 128),
            f.title.slice(0, 300),
            f.description.slice(0, 4000),
            f.severity,
            Math.max(1, Math.min(5, Math.round(f.priority))),
            f.priorityReason.slice(0, 500),
            JSON.stringify(f.evidenceJson ?? {}),
            f.affectedUrl.slice(0, 2048),
            f.affectedElement ? f.affectedElement.slice(0, 1000) : null,
            metricVal,
            f.metricUnit ? f.metricUnit.slice(0, 32) : null,
            f.documentationUrl ? f.documentationUrl.slice(0, 2048) : null,
            f.recommendedAction.slice(0, 2000),
            fingerprint,
          ]
        );
        if (res.rows[0]) {
          savedFindings.push(mapFindingRow(res.rows[0]));
        }
      }

      return {
        scan: mapScanRow(scanRes.rows[0]!),
        results: savedResults,
        findings: savedFindings,
      };
    },
    { client }
  );
}

/**
 * Transitions queued|running -> failed. Rejects terminal-state overwrites.
 * Intentionally permits finalization even if the owner's profile was archived mid-scan.
 */
export async function failScan(
  uid: string,
  scanId: string,
  failureCode: string,
  safeFailureMessage: string,
  client?: PoolClient
): Promise<Scan> {
  const validScanId = assertValidUuid(scanId, 'scanId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertClientRlsIdentity(tx, verifiedUid);

      const lockRes = await tx.query<ScanRow>(
        `SELECT * FROM scans WHERE id = $1 AND owner_uid = $2 FOR UPDATE`,
        [validScanId, verifiedUid]
      );
      const current = lockRes.rows[0];
      if (!current) {
        throw new AppError(404, 'SCAN_NOT_FOUND', 'Scan not found.');
      }
      if (current.status !== 'queued' && current.status !== 'running') {
        throw new AppError(
          409,
          'INVALID_SCAN_TRANSITION',
          `Cannot fail scan already in terminal status ${current.status}.`
        );
      }

      const res = await tx.query<ScanRow>(
        `UPDATE scans
         SET status = 'failed',
             completed_at = now(),
             failure_code = $3,
             safe_failure_message = $4
         WHERE id = $1 AND owner_uid = $2 AND status IN ('queued', 'running')
         RETURNING *`,
        [
          validScanId,
          verifiedUid,
          failureCode.slice(0, 64),
          safeFailureMessage.slice(0, 500),
        ]
      );
      return mapScanRow(res.rows[0]!);
    },
    { client }
  );
}

/**
 * Reads a full scan report for an active owner (including scans from archived sites).
 */
export async function getScanReport(
  uid: string,
  scanId: string,
  client?: PoolClient
): Promise<ScanReport | null> {
  const validScanId = assertValidUuid(scanId, 'scanId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const scanRes = await tx.query<ScanRow>(
        `SELECT * FROM scans WHERE id = $1 AND owner_uid = $2`,
        [validScanId, verifiedUid]
      );
      const scanRow = scanRes.rows[0];
      if (!scanRow) return null;

      const siteRes = await tx.query(
        `SELECT id, owner_uid, name, canonical_url, canonical_origin, created_at, updated_at, archived_at
         FROM sites WHERE id = $1 AND owner_uid = $2`,
        [scanRow.site_id, verifiedUid]
      );
      const resultsRes = await tx.query<ScanResultRow>(
        `SELECT * FROM scan_results WHERE scan_id = $1 AND owner_uid = $2 ORDER BY category ASC`,
        [validScanId, verifiedUid]
      );
      const findingsRes = await tx.query<FindingRow>(
        `SELECT * FROM findings
         WHERE scan_id = $1 AND owner_uid = $2
         ORDER BY priority ASC, category ASC, rule_id ASC`,
        [validScanId, verifiedUid]
      );

      const findings = findingsRes.rows.map(mapFindingRow);
      return {
        scan: mapScanRow(scanRow),
        site: mapSiteRow(siteRes.rows[0]!),
        results: resultsRes.rows.map(mapScanResultRow),
        findings,
        severityCounts: countSeverities(findings),
      };
    },
    { client }
  );
}

/**
 * Lists historical scans for a site owned by an active user (works for archived sites too).
 */
export async function listSiteScans(
  uid: string,
  siteId: string,
  limit = 50,
  client?: PoolClient
): Promise<Scan[]> {
  const validSiteId = assertValidUuid(siteId, 'siteId');
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const siteCheck = await tx.query<{ id: string }>(
        `SELECT id FROM sites WHERE id = $1 AND owner_uid = $2`,
        [validSiteId, verifiedUid]
      );
      if (!siteCheck.rows[0]) {
        throw new AppError(404, 'SITE_NOT_FOUND', 'Website not found.');
      }

      const res = await tx.query<ScanRow>(
        `SELECT * FROM scans
         WHERE site_id = $1 AND owner_uid = $2
         ORDER BY created_at DESC
         LIMIT $3`,
        [validSiteId, verifiedUid, safeLimit]
      );
      return res.rows.map(mapScanRow);
    },
    { client }
  );
}

export async function listRecentScans(
  uid: string,
  limit = 20,
  client?: PoolClient
): Promise<Scan[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);
      const res = await tx.query<ScanRow>(
        `SELECT * FROM scans
         WHERE owner_uid = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [verifiedUid, safeLimit]
      );
      return res.rows.map(mapScanRow);
    },
    { client }
  );
}

export async function getFindingById(
  uid: string,
  findingId: string,
  client?: PoolClient
): Promise<{ finding: Finding; scan: Scan } | null> {
  const validFindingId = assertValidUuid(findingId, 'findingId');

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);

      const fRes = await tx.query<FindingRow>(
        `SELECT * FROM findings WHERE id = $1 AND owner_uid = $2`,
        [validFindingId, verifiedUid]
      );
      const fRow = fRes.rows[0];
      if (!fRow) return null;

      const sRes = await tx.query<ScanRow>(
        `SELECT * FROM scans WHERE id = $1 AND owner_uid = $2`,
        [fRow.scan_id, verifiedUid]
      );
      return {
        finding: mapFindingRow(fRow),
        scan: mapScanRow(sRes.rows[0]!),
      };
    },
    { client }
  );
}

export async function listTopFindings(
  uid: string,
  limit = 10,
  client?: PoolClient
): Promise<Finding[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));

  return withVerifiedUserTransaction(
    uid,
    async (tx, verifiedUid) => {
      await assertActiveProfile(tx, verifiedUid);
      const res = await tx.query<FindingRow>(
        `SELECT * FROM findings
         WHERE owner_uid = $1
         ORDER BY priority ASC, created_at DESC
         LIMIT $2`,
        [verifiedUid, safeLimit]
      );
      return res.rows.map(mapFindingRow);
    },
    { client }
  );
}

/**
 * Compares two completed scans belonging to the same website.
 * Reports factual deltas only without claiming causal proof.
 */
export async function compareScans(
  uid: string,
  baselineScanId: string,
  currentScanId: string,
  client?: PoolClient
): Promise<ScanComparison> {
  const baselineReport = await getScanReport(uid, baselineScanId, client);
  const currentReport = await getScanReport(uid, currentScanId, client);

  if (!baselineReport || !currentReport) {
    throw new AppError(404, 'SCAN_NOT_FOUND', 'One or both scans could not be found.');
  }
  if (baselineReport.scan.siteId !== currentReport.scan.siteId) {
    throw new AppError(400, 'SITE_MISMATCH', 'Cannot compare scans from different websites.');
  }
  if (baselineReport.scan.deviceProfile !== currentReport.scan.deviceProfile) {
    throw new AppError(
      400,
      'DEVICE_MISMATCH',
      'Compare scans using the same device profile (mobile vs mobile, desktop vs desktop).'
    );
  }
  if (baselineReport.scan.status !== 'completed' || currentReport.scan.status !== 'completed') {
    throw new AppError(409, 'SCAN_NOT_COMPLETED', 'Both scans must be completed before comparison.');
  }

  const baseScores = new Map(baselineReport.results.map((r) => [r.category, r.score]));
  const currScores = new Map(currentReport.results.map((r) => [r.category, r.score]));
  const categories: AuditCategory[] = ['performance', 'seo', 'accessibility', 'best_practices'];

  const categoryDeltas = categories.map((category) => {
    const baselineScore = baseScores.get(category) ?? null;
    const currentScore = currScores.get(category) ?? null;
    const delta =
      baselineScore !== null && currentScore !== null
        ? Number((currentScore - baselineScore).toFixed(2))
        : null;
    return { category, baselineScore, currentScore, delta };
  });

  const baseFingerprints = new Set(baselineReport.findings.map((f) => f.fingerprint));
  const currFingerprints = new Set(currentReport.findings.map((f) => f.fingerprint));

  const newFindings = currentReport.findings.filter((f) => !baseFingerprints.has(f.fingerprint));
  const resolvedFindings = baselineReport.findings.filter((f) => !currFingerprints.has(f.fingerprint));

  return {
    baselineScanId: baselineReport.scan.id,
    currentScanId: currentReport.scan.id,
    siteId: baselineReport.scan.siteId,
    deviceProfile: currentReport.scan.deviceProfile,
    categoryDeltas,
    findingCounts: {
      baseline: baselineReport.findings.length,
      current: currentReport.findings.length,
      delta: currentReport.findings.length - baselineReport.findings.length,
    },
    severityDistribution: {
      baseline: baselineReport.severityCounts,
      current: currentReport.severityCounts,
    },
    newFindings,
    resolvedFindings,
    note: 'A comparison shows differences between two scans at different points in time. It does not by itself prove a specific change caused a score improvement.',
  };
}
