'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  Alert,
  Badge,
  Button,
  Card,
  ScanStatusBadge,
  ScoreRing,
  SeverityBadge,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';
import type { ScanMetadataV1, ScanReport } from '@/types/domain';

export default function ScanReportPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { profile, refreshSession } = useAuth();
  const [report, setReport] = useState<ScanReport | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [rescanning, setRescanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!profile || !id) return;
    let active = true;
    apiFetch<{ report: ScanReport }>(`/api/scans/${id}`)
      .then((res) => {
        if (active) setReport(res.report);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load scan report.');
      });
    return () => {
      active = false;
    };
  }, [profile, id]);

  const handleRescan = async () => {
    setError(null);
    setRescanning(true);
    try {
      const res = await apiFetch<{ scans: Array<{ id: string }> }>(`/api/scans/${id}/rescan`, {
        method: 'POST',
        json: {},
      });
      await refreshSession();
      if (res.scans[0]) {
        router.push(`/scans/${res.scans[0].id}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rescan failed.');
    } finally {
      setRescanning(false);
    }
  };

  const metadata = report?.scan.rawMetadata as Partial<ScanMetadataV1> | undefined;
  const filteredFindings =
    report?.findings.filter(
      (f) => categoryFilter === 'all' || f.category === categoryFilter
    ) ?? [];

  return (
    <AppShell
      title="Audit Report"
      subtitle={
        report
          ? `${report.site.name} · ${report.scan.submittedUrl} (${report.scan.deviceProfile})`
          : 'Loading audit report...'
      }
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => router.back()}>
            <ArrowLeft className="h-4 w-4" />
            Back
          </Button>
          {report && !report.site.archivedAt && (
            <Button size="sm" loading={rescanning} onClick={handleRescan}>
              <RefreshCw className="h-4 w-4" />
              Rescan
            </Button>
          )}
        </div>
      }
    >
      {error && <Alert variant="error">{error}</Alert>}

      {report && (
        <>
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <ScanStatusBadge status={report.scan.status} />
                  <Badge tone="blue">{report.scan.deviceProfile}</Badge>
                  <span className="text-xs text-slate-500">
                    Scanner: {report.scan.scannerVersion}
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  Started: {report.scan.startedAt ? new Date(report.scan.startedAt).toLocaleString() : '—'} ·
                  Completed: {report.scan.completedAt ? new Date(report.scan.completedAt).toLocaleString() : '—'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <Badge tone="red">Critical: {report.severityCounts.critical}</Badge>
                <Badge tone="amber">High: {report.severityCounts.high}</Badge>
                <Badge tone="blue">Medium: {report.severityCounts.medium}</Badge>
                <Badge tone="slate">Low: {report.severityCounts.low}</Badge>
              </div>
            </div>

            {report.scan.status === 'failed' && (
              <Alert variant="error" title={`Scan failed (${report.scan.failureCode ?? 'ERROR'})`} className="mt-4">
                {report.scan.safeFailureMessage ?? 'The scan could not complete.'}
              </Alert>
            )}
          </Card>

          {/* Four Audit Categories */}
          <Card>
            <h2 className="text-base font-semibold text-slate-900 mb-5">Category Scores</h2>
            <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
              {(['performance', 'seo', 'accessibility', 'best_practices'] as const).map((cat) => {
                const r = report.results.find((item) => item.category === cat);
                return (
                  <ScoreRing
                    key={cat}
                    score={r ? r.score : null}
                    label={cat.replace('_', ' ')}
                  />
                );
              })}
            </div>
          </Card>

          {/* Lab Metrics */}
          {metadata?.labMetrics && Object.keys(metadata.labMetrics).length > 0 && (
            <Card>
              <h2 className="text-base font-semibold text-slate-900 mb-4">Lab Metrics</h2>
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {Object.entries(metadata.labMetrics).map(([key, metric]) => (
                  <div key={key} className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-[11px] font-medium uppercase leading-snug text-slate-500">
                      {key.replaceAll('-', ' ')}
                    </p>
                    <p className="mt-1 text-base font-bold tabular-nums text-slate-900">
                      {metric.displayValue ?? (metric.value !== null ? `${metric.value} ${metric.unit}` : '—')}
                    </p>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* Measurement Limitations */}
          {metadata?.limitations && metadata.limitations.length > 0 && (
            <Alert variant="info" title="Measurement source & limitations">
              <ul className="list-disc pl-4 space-y-1 text-xs">
                {metadata.limitations.map((lim, i) => (
                  <li key={i}>{lim}</li>
                ))}
              </ul>
            </Alert>
          )}

          {/* Findings */}
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <h2 className="text-base font-semibold text-slate-900">
                Audit Findings ({filteredFindings.length})
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {['all', 'performance', 'seo', 'accessibility', 'best_practices'].map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`min-h-8 rounded-md px-3 py-1.5 text-xs font-medium capitalize cursor-pointer ${
                      categoryFilter === cat
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {cat.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            {filteredFindings.length === 0 ? (
              <p className="text-sm text-slate-600">No findings recorded for the selected category.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {filteredFindings.map((f) => (
                  <li key={f.id} className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <SeverityBadge severity={f.severity} />
                        <Badge tone="slate">{f.category.replace('_', ' ')}</Badge>
                        <span className="font-mono text-xs text-slate-500">{f.ruleId}</span>
                      </div>
                      <Link
                        href={`/findings/${f.id}`}
                        className="block font-semibold text-slate-900 hover:text-blue-600"
                      >
                        {f.title}
                      </Link>
                      <p className="text-xs text-slate-600 line-clamp-2">{f.description}</p>
                    </div>
                    <Link
                      href={`/findings/${f.id}`}
                      className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      Inspect &amp; AI Explain
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </AppShell>
  );
}
