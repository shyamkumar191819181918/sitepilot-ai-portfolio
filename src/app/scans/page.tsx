'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Activity } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Input,
  ScanStatusBadge,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';
import type { DeviceSelection, Scan, Site } from '@/types/domain';

export default function ScansPage() {
  const { profile, usage, refreshSession } = useAuth();
  const [sites, setSites] = useState<Site[]>([]);
  const [scans, setScans] = useState<Scan[]>([]);
  const [siteId, setSiteId] = useState('');
  const [url, setUrl] = useState('');
  const [device, setDevice] = useState<DeviceSelection>('mobile');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [sRes, scRes] = await Promise.all([
        apiFetch<{ sites: Site[] }>('/api/sites'),
        apiFetch<{ scans: Scan[] }>('/api/scans'),
      ]);
      setSites(sRes.sites);
      setScans(scRes.scans);
      if (sRes.sites[0] && !siteId) {
        setSiteId(sRes.sites[0].id);
        setUrl(sRes.sites[0].canonicalUrl);
      }
    } catch {
      // handled by AppShell
    }
  }, [siteId]);

  useEffect(() => {
    if (!profile) return;
    let active = true;
    Promise.all([
      apiFetch<{ sites: Site[] }>('/api/sites'),
      apiFetch<{ scans: Scan[] }>('/api/scans'),
    ])
      .then(([sRes, scRes]) => {
        if (!active) return;
        setSites(sRes.sites);
        setScans(scRes.scans);
        if (sRes.sites[0]) {
          setSiteId((prev) => prev || sRes.sites[0]!.id);
          setUrl((prev) => prev || sRes.sites[0]!.canonicalUrl);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [profile]);

  const handleSiteChange = (nextId: string) => {
    setSiteId(nextId);
    const selected = sites.find((s) => s.id === nextId);
    if (selected) setUrl(selected.canonicalUrl);
  };

  const handleStartScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setRunning(true);
    try {
      const res = await apiFetch<{ scans: Scan[]; quotaRemaining: number }>('/api/scans', {
        method: 'POST',
        json: { siteId, url: url.trim(), device },
      });
      setNotice(
        `Scan request processed (${res.scans.map((s) => `${s.deviceProfile}: ${s.status}`).join(', ')}). Remaining daily credits: ${res.quotaRemaining}.`
      );
      await Promise.all([load(), refreshSession()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start scan.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <AppShell
      title="Scans"
      subtitle="Run mobile, desktop, or dual-device PageSpeed Insights audits and inspect historical results."
    >
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-base font-semibold text-slate-900">Start a new scan</h2>
          {usage && (
            <span className="text-xs font-medium text-slate-600 tabular-nums">
              Daily credits remaining: {usage.scanRemaining} / {usage.scanLimit} · Burst limit: {usage.burstLimit}/{usage.burstWindowSeconds}s
            </span>
          )}
        </div>

        {error && <Alert variant="error" className="mb-4">{error}</Alert>}
        {notice && <Alert variant="success" className="mb-4">{notice}</Alert>}

        {sites.length === 0 ? (
          <p className="text-sm text-slate-600">
            <Link href="/sites" className="font-semibold text-blue-600 hover:underline">
              Register a website
            </Link>{' '}
            before starting a scan.
          </p>
        ) : (
          <form onSubmit={handleStartScan} className="grid gap-4 sm:grid-cols-12 sm:items-end">
            <div className="sm:col-span-3">
              <label htmlFor="scan-site" className="block text-sm font-medium text-slate-700 mb-1.5">
                Website
              </label>
              <select
                id="scan-site"
                value={siteId}
                onChange={(e) => handleSiteChange(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-5">
              <Input
                id="scan-target-url"
                label="Page URL (same origin)"
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="scan-device" className="block text-sm font-medium text-slate-700 mb-1.5">
                Device
              </label>
              <select
                id="scan-device"
                value={device}
                onChange={(e) => setDevice(e.target.value as DeviceSelection)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="mobile">Mobile (1)</option>
                <option value="desktop">Desktop (1)</option>
                <option value="both">Both (2)</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <Button type="submit" loading={running} disabled={!profile} className="w-full">
                Run scan
              </Button>
            </div>
          </form>
        )}
      </Card>

      {scans.length === 0 ? (
        <EmptyState
          icon={<Activity className="h-6 w-6" />}
          title="No scans recorded"
          description="Your completed, running, and failed audit scans will appear here."
        />
      ) : (
        <Card>
          <h2 className="text-base font-semibold text-slate-900 mb-4">Scan History</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-4">Submitted URL</th>
                  <th className="py-2 pr-4">Device</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Timestamp</th>
                  <th className="py-2 text-right">Report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scans.map((scan) => (
                  <tr key={scan.id}>
                    <td className="py-3 pr-4 font-mono text-xs text-slate-800 max-w-sm truncate">
                      {scan.submittedUrl}
                    </td>
                    <td className="py-3 pr-4 capitalize">{scan.deviceProfile}</td>
                    <td className="py-3 pr-4"><ScanStatusBadge status={scan.status} /></td>
                    <td className="py-3 pr-4 text-xs text-slate-500">
                      {new Date(scan.createdAt).toLocaleString()}
                    </td>
                    <td className="py-3 text-right">
                      <Link
                        href={`/scans/${scan.id}`}
                        className="text-xs font-semibold text-blue-600 hover:underline"
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </AppShell>
  );
}
