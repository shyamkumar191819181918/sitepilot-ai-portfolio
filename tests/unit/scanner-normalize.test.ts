import { describe, expect, it } from 'vitest';
import { normalizePageSpeedPayload } from '@/lib/scanner/pagespeed';
import { computeFindingFingerprint } from '@/lib/db/repositories/scans';

describe('PageSpeed 4-Category Audit Normalizer', () => {
  it('normalizes scores, lab metrics, field metrics, limitations, and findings', () => {
    const sample = {
      analysisUTCTimestamp: '2026-12-29T10:00:00.000Z',
      loadingExperience: {
        metrics: {
          LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2400, category: 'AVERAGE' },
        },
      },
      lighthouseResult: {
        requestedUrl: 'https://example.com/',
        finalUrl: 'https://example.com/',
        lighthouseVersion: '12.5.0',
        categories: {
          performance: {
            id: 'performance',
            title: 'Performance',
            score: 0.72,
            auditRefs: [
              { id: 'largest-contentful-paint', weight: 25, group: 'metrics' },
              { id: 'render-blocking-resources', weight: 10, group: 'load-opportunities' },
            ],
          },
          seo: {
            id: 'seo',
            title: 'SEO',
            score: 0.85,
            auditRefs: [{ id: 'meta-description', weight: 1 }],
          },
          accessibility: {
            id: 'accessibility',
            title: 'Accessibility',
            score: 0.65,
            auditRefs: [{ id: 'image-alt', weight: 10 }],
          },
          'best-practices': {
            id: 'best-practices',
            title: 'Best Practices',
            score: 1.0,
            auditRefs: [{ id: 'errors-in-console', weight: 1 }],
          },
        },
        audits: {
          'largest-contentful-paint': {
            id: 'largest-contentful-paint',
            title: 'Largest Contentful Paint',
            description: 'Measures loading performance.',
            score: 0.45,
            numericValue: 3800,
            numericUnit: 'millisecond',
            displayValue: '3.8 s',
          },
          'render-blocking-resources': {
            id: 'render-blocking-resources',
            title: 'Eliminate render-blocking resources',
            description: 'Learn more at https://developer.chrome.com/docs/lighthouse/performance/render-blocking-resources/',
            score: 0.2,
            numericValue: 640,
            numericUnit: 'millisecond',
            displayValue: 'Potential savings of 640 ms',
            details: { items: [{ url: 'https://example.com/app.css' }] },
          },
          'meta-description': {
            id: 'meta-description',
            title: 'Document does not have a meta description',
            description: 'Meta descriptions help SEO.',
            score: 0,
          },
          'image-alt': {
            id: 'image-alt',
            title: 'Image elements do not have [alt] attributes',
            description: 'Provide alternative text.',
            score: 0,
            details: { items: [{ node: { selector: 'img.hero' } }] },
          },
          'errors-in-console': {
            id: 'errors-in-console',
            title: 'No browser errors logged to the console',
            description: 'Passed.',
            score: 1,
          },
        },
      },
    };

    const normalized = normalizePageSpeedPayload(sample, 'https://example.com/', 'mobile');
    expect(normalized.scannerVersion).toBe('pagespeed-v5/lh-12.5.0');
    expect(normalized.results).toHaveLength(4);

    const perf = normalized.results.find((r) => r.category === 'performance');
    expect(perf?.score).toBe(72);
    expect(perf?.scoreMode).toBe('hybrid');

    const bp = normalized.results.find((r) => r.category === 'best_practices');
    expect(bp?.score).toBe(100);

    expect(normalized.metadata.schemaVersion).toBe(1);
    expect(normalized.metadata.labMetrics['largest-contentful-paint']?.value).toBe(3800);
    expect(normalized.metadata.fieldMetrics.LARGEST_CONTENTFUL_PAINT_MS?.value).toBe(2400);

    // Passing console audit must NOT produce a finding
    expect(normalized.findings.some((f) => f.ruleId === 'errors-in-console')).toBe(false);
    // Failing image-alt accessibility finding should be critical with selector
    const alt = normalized.findings.find((f) => f.ruleId === 'image-alt');
    expect(alt?.severity).toBe('critical');
    expect(alt?.affectedElement).toBe('img.hero');
  });

  it('produces deterministic finding fingerprints', () => {
    const a = computeFindingFingerprint({
      category: 'accessibility',
      sourceEngine: 'pagespeed_lighthouse',
      ruleId: 'image-alt',
      affectedUrl: 'https://example.com/',
      affectedElement: 'img.hero',
    });
    const b = computeFindingFingerprint({
      category: 'accessibility',
      sourceEngine: 'pagespeed_lighthouse',
      ruleId: 'image-alt',
      affectedUrl: 'https://example.com/',
      affectedElement: 'img.hero',
    });
    expect(a).toBe(b);
    expect(a).toHaveLength(64);
  });
});
