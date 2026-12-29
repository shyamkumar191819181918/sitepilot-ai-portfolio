import type { DeviceProfile, DeviceSelection, Scan } from '@/types/domain';
import { validatePublicUrlWithDns } from '@/lib/security/url-guard';
import { consumeBurstRateLimitAtomic } from '@/lib/db/repositories/usage';
import {
  completeScanWithResults,
  failScan,
  markScanRunning,
  reserveScansAtomic,
} from '@/lib/db/repositories/scans';
import { runPageSpeedScan } from './pagespeed';
import { AppError } from '@/lib/utils/errors';

export function expandDeviceSelection(selection: DeviceSelection): DeviceProfile[] {
  if (selection === 'both') return ['mobile', 'desktop'];
  return [selection];
}

/**
 * Orchestrates a complete scan lifecycle:
 * 1. Validate URL + DNS OUTSIDE any DB transaction (pre-reservation failure costs 0 quota).
 * 2. Enforce distributed PostgreSQL burst limit (5 requests / 60s across instances).
 * 3. Reserve quota + insert queued scans in ONE atomic DB transaction.
 * 4. Run each PageSpeed scan outside DB transactions, then finalize safely.
 *
 * Archival safety: once reserved, step 4 completes/fails even if the user's
 * profile is archived mid-scan.
 */
export async function executeScanRequest(
  uid: string,
  input: {
    siteId: string;
    url: string;
    device: DeviceSelection;
    rescanOfScanId?: string | null;
    idempotencyKey?: string | null;
  }
): Promise<{
  scans: Scan[];
  quotaUsed: number;
  quotaLimit: number;
  quotaRemaining: number;
}> {
  // 1. Pre-reservation SSRF + DNS check (ZERO quota consumed on failure)
  const validated = await validatePublicUrlWithDns(input.url);

  // 2. Distributed burst limiter
  const burst = await consumeBurstRateLimitAtomic(uid, 'scan_create');
  if (!burst.allowed) {
    throw new AppError(
      429,
      'SCAN_BURST_LIMITED',
      `Too many scan requests. Please wait ${burst.retryAfterSeconds}s before trying again.`,
      { retryAfterSeconds: burst.retryAfterSeconds, limit: burst.limit }
    );
  }

  // 3. Atomic reservation (profiles -> sites -> usage_limits -> scans)
  const devices = expandDeviceSelection(input.device);
  const reservation = await reserveScansAtomic(uid, {
    siteId: input.siteId,
    submittedUrl: validated.normalizedUrl,
    devices,
    rescanOfScanId: input.rescanOfScanId ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
  });

  // 4. Execute each reserved scan outside any DB transaction
  const updatedScans: Scan[] = [];
  for (const queuedScan of reservation.scans) {
    try {
      await markScanRunning(uid, queuedScan.id);
      const output = await runPageSpeedScan(queuedScan.submittedUrl, queuedScan.deviceProfile);
      const completed = await completeScanWithResults(uid, queuedScan.id, {
        metadata: output.metadata,
        results: output.results,
        findings: output.findings,
      });
      updatedScans.push(completed.scan);
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'SCAN_EXECUTION_FAILED';
      const safeMsg =
        err instanceof AppError
          ? err.message
          : 'The external website scan could not be completed.';
      const failed = await failScan(uid, queuedScan.id, code, safeMsg);
      updatedScans.push(failed);
    }
  }

  return {
    scans: updatedScans,
    quotaUsed: reservation.quotaUsed,
    quotaLimit: reservation.quotaLimit,
    quotaRemaining: reservation.quotaRemaining,
  };
}
