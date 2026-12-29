import { z } from 'zod';
import type {
  AuditCategory,
  DeviceProfile,
  ScanMetadataV1,
  Severity,
} from '@/types/domain';
import type {
  NewFindingInput,
  NewScanResultInput,
} from '@/lib/db/repositories/scans';
import { getServerEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/errors';

const lighthouseAuditSchema = z.object({
  id: z.string(),
  title: z.string().default('Untitled audit'),
  description: z.string().default(''),
  score: z.number().min(0).max(1).nullable().optional(),
  scoreDisplayMode: z.string().optional(),
  displayValue: z.string().optional(),
  numericValue: z.number().optional(),
  numericUnit: z.string().optional(),
  details: z
    .object({
      items: z.array(z.record(z.string(), z.unknown())).optional(),
    })
    .passthrough()
    .optional(),
});

const lighthouseCategorySchema = z.object({
  id: z.string(),
  title: z.string().optional(),
  score: z.number().min(0).max(1).nullable().optional(),
  auditRefs: z
    .array(
      z.object({
        id: z.string(),
        weight: z.number().optional(),
        group: z.string().optional(),
      })
    )
    .optional(),
});

const pageSpeedResponseSchema = z.object({
  id: z.string().optional(),
  analysisUTCTimestamp: z.string().optional(),
  loadingExperience: z
    .object({
      metrics: z
        .record(
          z.string(),
          z.object({
            percentile: z.number().optional(),
            category: z.string().optional(),
          })
        )
        .optional(),
    })
    .optional(),
  lighthouseResult: z.object({
    requestedUrl: z.string().optional(),
    finalUrl: z.string().optional(),
    finalDisplayedUrl: z.string().optional(),
    fetchTime: z.string().optional(),
    lighthouseVersion: z.string().optional(),
    categories: z.record(z.string(), lighthouseCategorySchema).default({}),
    audits: z.record(z.string(), lighthouseAuditSchema).default({}),
    runWarnings: z.array(z.string()).optional(),
  }),
});

export type PageSpeedRawResponse = z.infer<typeof pageSpeedResponseSchema>;

const CATEGORY_MAP: Record<string, AuditCategory> = {
  performance: 'performance',
  seo: 'seo',
  accessibility: 'accessibility',
  'best-practices': 'best_practices',
};

const LAB_METRIC_IDS = [
  'first-contentful-paint',
  'largest-contentful-paint',
  'total-blocking-time',
  'cumulative-layout-shift',
  'speed-index',
  'interactive',
];

function classifySeverity(category: AuditCategory, score: number | null, weight = 0): Severity {
  if (score === null) return 'info';
  if (score <= 0.25) {
    if (category === 'accessibility' || weight >= 10) return 'critical';
    return 'high';
  }
  if (score <= 0.5) return weight >= 5 ? 'high' : 'medium';
  if (score <= 0.89) return 'low';
  return 'info';
}

function severityToPriority(severity: Severity): { priority: number; reason: string } {
  switch (severity) {
    case 'critical':
      return { priority: 1, reason: 'Severe impact on usability, accessibility, or core metrics (score ≤ 0.25).' };
    case 'high':
      return { priority: 2, reason: 'High-impact audit failure likely degrading user experience or visibility.' };
    case 'medium':
      return { priority: 3, reason: 'Moderate issue worth scheduling in upcoming optimization work.' };
    case 'low':
      return { priority: 4, reason: 'Minor improvement opportunity with limited standalone impact.' };
    default:
      return { priority: 5, reason: 'Informational diagnostic item.' };
  }
}

function extractDocumentationUrl(description: string): string | null {
  const match = /https:\/\/(?:developer\.chrome\.com|web\.dev|dequeuniversity\.com)\/[^\s)]+/.exec(
    description
  );
  return match ? match[0] : null;
}

function stripMarkdownLinks(text: string): string {
  return text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1').trim();
}

function extractAffectedElement(details?: { items?: Array<Record<string, unknown>> }): string | null {
  const first = details?.items?.[0];
  if (!first) return null;
  const node = first.node as { selector?: string; snippet?: string } | undefined;
  if (node?.selector) return String(node.selector).slice(0, 500);
  if (node?.snippet) return String(node.snippet).slice(0, 500);
  if (typeof first.url === 'string') return first.url.slice(0, 500);
  return null;
}

export function normalizePageSpeedPayload(
  raw: PageSpeedRawResponse,
  requestedUrl: string,
  deviceProfile: DeviceProfile
): {
  scannerVersion: string;
  metadata: ScanMetadataV1;
  results: NewScanResultInput[];
  findings: NewFindingInput[];
} {
  const lh = raw.lighthouseResult;
  const finalUrl = lh.finalDisplayedUrl ?? lh.finalUrl ?? requestedUrl;
  const fetchedAt = lh.fetchTime ?? raw.analysisUTCTimestamp ?? new Date().toISOString();
  const scannerVersion = lh.lighthouseVersion
    ? `pagespeed-v5/lh-${lh.lighthouseVersion}`
    : 'pagespeed-v5';

  const labMetrics: ScanMetadataV1['labMetrics'] = {};
  for (const metricId of LAB_METRIC_IDS) {
    const audit = lh.audits[metricId];
    if (audit) {
      labMetrics[metricId] = {
        value: typeof audit.numericValue === 'number' && Number.isFinite(audit.numericValue)
          ? Number(audit.numericValue.toFixed(4))
          : null,
        unit: audit.numericUnit ?? 'unitless',
        displayValue: audit.displayValue,
      };
    }
  }

  const fieldMetrics: ScanMetadataV1['fieldMetrics'] = {};
  const cruX = raw.loadingExperience?.metrics ?? {};
  for (const [key, entry] of Object.entries(cruX)) {
    fieldMetrics[key] = {
      value: typeof entry.percentile === 'number' && Number.isFinite(entry.percentile)
        ? entry.percentile
        : null,
      unit: key.includes('LAYOUT_SHIFT') ? 'score_x100' : 'ms',
      category: entry.category,
    };
  }

  const limitations: string[] = [];
  if (Object.keys(fieldMetrics).length === 0) {
    limitations.push('No Chrome UX Report (CrUX) real-user field data was available for this URL.');
  }
  if (lh.runWarnings?.length) {
    for (const warning of lh.runWarnings.slice(0, 5)) {
      limitations.push(warning.slice(0, 300));
    }
  }
  limitations.push(`Measured as a single ${deviceProfile} lab snapshot; scores naturally vary across runs.`);

  const categorySummaries: ScanMetadataV1['categorySummaries'] = {};
  const results: NewScanResultInput[] = [];
  const findings: NewFindingInput[] = [];

  for (const [lhKey, mappedCategory] of Object.entries(CATEGORY_MAP)) {
    const cat = lh.categories[lhKey];
    const score =
      cat && typeof cat.score === 'number' && Number.isFinite(cat.score)
        ? Number((cat.score * 100).toFixed(2))
        : null;

    const auditRefs = cat?.auditRefs ?? [];
    categorySummaries[mappedCategory] = {
      score,
      auditCount: auditRefs.length,
    };

    const hasFieldForPerf =
      mappedCategory === 'performance' && Object.keys(fieldMetrics).length > 0;

    results.push({
      category: mappedCategory,
      score,
      scoreSource: hasFieldForPerf ? 'pagespeed_lighthouse_and_crux' : 'pagespeed_lighthouse_lab',
      scoreMode: hasFieldForPerf ? 'hybrid' : 'lab',
      metricsJson: mappedCategory === 'performance' ? { lab: labMetrics, field: fieldMetrics } : {},
      rawSummaryJson: {
        lighthouseKey: lhKey,
        title: cat?.title ?? mappedCategory,
        auditCount: auditRefs.length,
        deviceProfile,
      },
    });

    for (const ref of auditRefs) {
      const audit = lh.audits[ref.id];
      if (!audit) continue;
      // Only create actionable findings for non-passing audits
      if (
        audit.scoreDisplayMode === 'notApplicable' ||
        audit.scoreDisplayMode === 'manual' ||
        audit.scoreDisplayMode === 'informative'
      ) {
        continue;
      }
      if (typeof audit.score !== 'number' || audit.score >= 0.9) continue;

      const severity = classifySeverity(mappedCategory, audit.score, ref.weight ?? 0);
      const { priority, reason } = severityToPriority(severity);
      const docUrl = extractDocumentationUrl(audit.description);
      const cleanDesc = stripMarkdownLinks(audit.description) || audit.title;

      findings.push({
        category: mappedCategory,
        sourceEngine: 'pagespeed_lighthouse',
        ruleId: audit.id,
        title: audit.title,
        description: cleanDesc,
        severity,
        priority,
        priorityReason: reason,
        evidenceJson: {
          score: audit.score,
          displayValue: audit.displayValue ?? null,
          weight: ref.weight ?? 0,
          group: ref.group ?? null,
          sampleItems: (audit.details?.items ?? []).slice(0, 5),
        },
        affectedUrl: finalUrl,
        affectedElement: extractAffectedElement(audit.details),
        metricValue:
          typeof audit.numericValue === 'number' && Number.isFinite(audit.numericValue)
            ? Number(audit.numericValue.toFixed(4))
            : null,
        metricUnit: audit.numericUnit ?? null,
        documentationUrl: docUrl,
        recommendedAction:
          audit.displayValue
            ? `Address "${audit.title}" (${audit.displayValue}) and re-run a ${deviceProfile} scan to confirm.`
            : `Resolve "${audit.title}" following the linked web standards documentation and re-run a ${deviceProfile} scan.`,
      });
    }
  }

  return {
    scannerVersion,
    metadata: {
      schemaVersion: 1,
      sourceEngine: 'pagespeed_insights_v5',
      requestedUrl,
      finalUrl,
      fetchedAt,
      labMetrics,
      fieldMetrics,
      limitations,
      categorySummaries,
    },
    results,
    findings,
  };
}

export async function runPageSpeedScan(
  targetUrl: string,
  deviceProfile: DeviceProfile
): Promise<{
  scannerVersion: string;
  metadata: ScanMetadataV1;
  results: NewScanResultInput[];
  findings: NewFindingInput[];
}> {
  const env = getServerEnv();
  if (!env.PAGESPEED_API_KEY) {
    throw new AppError(
      503,
      'PAGESPEED_NOT_CONFIGURED',
      'PageSpeed Insights API key is not configured on the server.'
    );
  }

  const endpoint = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  endpoint.searchParams.set('url', targetUrl);
  endpoint.searchParams.set('strategy', deviceProfile);
  endpoint.searchParams.set('key', env.PAGESPEED_API_KEY);
  endpoint.searchParams.append('category', 'performance');
  endpoint.searchParams.append('category', 'seo');
  endpoint.searchParams.append('category', 'accessibility');
  endpoint.searchParams.append('category', 'best-practices');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.PAGESPEED_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });

    if (!response.ok) {
      const status = response.status;
      if (status === 429) {
        throw new AppError(429, 'PAGESPEED_RATE_LIMITED', 'PageSpeed Insights rate limit reached.');
      }
      if (status === 400) {
        throw new AppError(422, 'PAGESPEED_REJECTED_URL', 'PageSpeed Insights could not analyze the requested URL.');
      }
      throw new AppError(502, 'PAGESPEED_UPSTREAM_ERROR', `PageSpeed Insights returned HTTP ${status}.`);
    }

    const rawBytes = await response.arrayBuffer();
    if (rawBytes.byteLength > env.PAGESPEED_MAX_RESPONSE_BYTES) {
      throw new AppError(502, 'PAGESPEED_RESPONSE_TOO_LARGE', 'PageSpeed response exceeded the configured safety limit.');
    }

    const json = JSON.parse(Buffer.from(rawBytes).toString('utf8'));
    const parsed = pageSpeedResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new AppError(502, 'PAGESPEED_INVALID_PAYLOAD', 'PageSpeed Insights returned an unexpected payload shape.');
    }

    return normalizePageSpeedPayload(parsed.data, targetUrl, deviceProfile);
  } catch (err) {
    if (err instanceof AppError) throw err;
    if ((err as { name?: string })?.name === 'AbortError') {
      throw new AppError(504, 'PAGESPEED_TIMEOUT', 'PageSpeed Insights request timed out.');
    }
    throw new AppError(502, 'PAGESPEED_NETWORK_ERROR', 'Unable to reach PageSpeed Insights service.');
  } finally {
    clearTimeout(timer);
  }
}
