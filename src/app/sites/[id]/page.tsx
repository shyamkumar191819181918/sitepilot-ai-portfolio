'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Activity, Archive, ArrowLeft, GitCompare, Save } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  ScanStatusBadge,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';
import type { DeviceSelection, Scan, ScanComparison, Site } from '@/types/domain';

export default function SiteDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { profile, refreshSession } = useAuth();

  const [site, setSite] = useState<Site | null>(null);
  const [scans, setScans] = useState<Scan[]>([]);
  const [editName, setEditName] = useState('');
  const [scanUrl, setScanUrl] = useState('');
  const [device, setDevice] = useState<DeviceSelection>('mobile');
  const [busy, setBusy] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [baselineId, setBaselineId] = useState('');
  const [currentId, setCurrentId] = useState('');
  const [comparison, setComparison] = useState<ScanComparison | null>(null);

  const loadData = useCallback(async () => {
    try {
      const res = await apiFetch<{ site: Site; scans: Scan[] }>(`/api/sites/${id}/scans`);
      setSite(res.site);
      setScans(res.scans);
      setEditName(res.site.name);
      setScanUrl((prev) => prev || res.site.canonicalUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load website details.');
    }
  }, [id]);

  useEffect(() => {
    if (!profile || !id) return;
    let active = true;
    apiFetch<{ site: Site; scans: Scan[] }>(`/api/sites/${id}/scans`)
      .then((res) => {
        if (!active) return;
        setSite(res.site);
        setScans(res.scans);
        setEditName(res.site.name);
        setScanUrl((prev) => prev || res.site.canonicalUrl);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load website details.');
      });
    return () => {
      active = false;
    };
  }, [profile, id]);

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ site: Site }>(`/api/sites/${id}`, {
        method: 'PATCH',
        json: { name: editName.trim() },
      });
      setSite(res.site);
      setNotice('Website name updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ scans: Scan[] }>('/api/scans', {
        method: 'POST',
        json: { siteId: id, url: scanUrl.trim(), device },
      });
      setNotice(`Scan finished (${res.scans.map((s) => `${s.deviceProfile}: ${s.status}`).join(', ')}).`);
      await Promise.all([loadData(), refreshSession()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scan could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const handleArchive = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/sites/${id}`, { method: 'DELETE' });
      setArchiveOpen(false);
      await loadData();
      setNotice('Website archived. Historical scans remain readable, and new scans are disabled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to archive website.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompare = async () => {
    if (!baselineId || !currentId) return;
    setError(null);
    try {
      const res = await apiFetch<{ comparison: ScanComparison }>(
        `/api/scans/compare?baseline=${encodeURIComponent(baselineId)}&current=${encodeURIComponent(currentId)}`
      );
      setComparison(res.comparison);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Comparison failed.');
    }
  };

  const completedScans = scans.filter((s) => s.status === 'completed');

  return (
    <AppShell
      title={site ? site.name : 'Website Details'}
      subtitle={site ? `${site.canonicalUrl}` : 'Loading website...'}
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => router.push('/sites')}>
            <ArrowLeft className="h-4 w-4" />
            All websites
          </Button>
          {site && !site.archivedAt && (
            <Button variant="danger" size="sm" onClick={() => setArchiveOpen(true)}>
              <Archive className="h-4 w-4" />
              Archive site
            </Button>
          )}
        </div>
      }
    >
      {site?.archivedAt && (
        <Alert variant="warning" title="Archived website">
          This site was archived on {new Date(site.archivedAt).toLocaleString()}. Its canonical URL
          remains reserved. Historical scans are preserved and readable below, but new scans are disabled.
        </Alert>
      )}
      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      {site && !site.archivedAt && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Activity className="h-4 w-4 text-blue-600" />
              Run a same-origin scan
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Any path under <span className="font-mono">{site.canonicalOrigin}</span> is allowed.
              Selecting Both consumes 2 daily scan credits atomically (all-or-nothing).
            </p>
            <form onSubmit={handleRunScan} className="mt-4 space-y-4">
              <Input
                id="scan-url"
                label="Page URL to scan"
                type="url"
                required
                value={scanUrl}
                onChange={(e) => setScanUrl(e.target.value)}
              />
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Device profile
                </label>
                <div className="flex flex-wrap gap-2">
                  {(['mobile', 'desktop', 'both'] as const).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setDevice(opt)}
                      className={`rounded-lg border px-3.5 py-2 text-xs font-semibold capitalize cursor-pointer ${
                        device === opt
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {opt === 'both' ? 'Both (2 credits)' : opt}
                    </button>
                  ))}
                </div>
              </div>
              <Button type="submit" loading={busy} className="w-full">
                Start scan
              </Button>
            </form>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-slate-900">Website settings</h2>
            <form onSubmit={handleRename} className="mt-4 space-y-4">
              <Input
                id="edit-site-name"
                label="Display name"
                required
                maxLength={120}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
              <Input
                id="site-origin-ro"
                label="Canonical origin (read-only)"
                value={site.canonicalOrigin}
                disabled
              />
              <Button type="submit" variant="outline" loading={busy}>
                <Save className="h-4 w-4" />
                Save name
              </Button>
            </form>
          </Card>
        </div>
      )}

      {/* Historical Scans */}
      <Card>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold text-slate-900">Historical Scans</h2>
          <Badge tone="slate">{scans.length} total</Badge>
        </div>
        {scans.length === 0 ? (
          <p className="text-sm text-slate-600">No scans have been run for this website yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-4">URL</th>
                  <th className="py-2 pr-4">Device</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Created</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scans.map((scan) => (
                  <tr key={scan.id}>
                    <td className="py-3 pr-4 font-mono text-xs text-slate-800 max-w-xs truncate">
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
                        className="font-medium text-blue-600 hover:underline text-xs"
                      >
                        View report
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Before/After Comparison */}
      {completedScans.length >= 2 && (
        <Card>
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <GitCompare className="h-4 w-4 text-indigo-600" />
            Before / After Scan Comparison
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Select two completed scans using the same device profile.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-3 sm:items-end">
            <div>
              <label htmlFor="baseline" className="block text-xs font-medium text-slate-700 mb-1">Baseline scan</label>
              <select
                id="baseline"
                value={baselineId}
                onChange={(e) => setBaselineId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select baseline...</option>
                {completedScans.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.deviceProfile} · {new Date(s.createdAt).toLocaleString()}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="current" className="block text-xs font-medium text-slate-700 mb-1">Current scan</label>
              <select
                id="current"
                value={currentId}
                onChange={(e) => setCurrentId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select current...</option>
                {completedScans.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.deviceProfile} · {new Date(s.createdAt).toLocaleString()}
                  </option>
                ))}
              </select>
            </div>
            <Button onClick={handleCompare} disabled={!baselineId || !currentId}>
              Compare scans
            </Button>
          </div>

          {comparison && (
            <div className="mt-5 space-y-4">
              <div className="grid gap-3 sm:grid-cols-4">
                {comparison.categoryDeltas.map((c) => (
                  <div key={c.category} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-xs font-medium uppercase text-slate-500">
                      {c.category.replace('_', ' ')}
                    </p>
                    <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                      {c.baselineScore ?? '—'} → {c.currentScore ?? '—'}
                    </p>
                    {c.delta !== null && (
                      <p className={`text-xs font-semibold ${c.delta >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                        {c.delta >= 0 ? `+${c.delta}` : c.delta} pts
                      </p>
                    )}
                  </div>
                ))}
              </div>
              <p className="text-xs text-slate-600">
                New findings: <strong>{comparison.newFindings.length}</strong> · Not seen in current scan:{' '}
                <strong>{comparison.resolvedFindings.length}</strong>. {comparison.note}
              </p>
            </div>
          )}
        </Card>
      )}

      <ConfirmDialog
        open={archiveOpen}
        title="Archive this website?"
        description="Archiving hides this website from your active list and disables new scans. Historical scans and findings remain preserved and readable, and the canonical URL remains reserved."
        confirmLabel="Archive website"
        danger
        loading={busy}
        onConfirm={handleArchive}
        onCancel={() => setArchiveOpen(false)}
      />
    </AppShell>
  );
}
