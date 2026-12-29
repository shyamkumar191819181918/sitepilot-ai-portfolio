'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Activity, ArrowRight, CheckSquare, Globe, Plus } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  Card,
  EmptyState,
  ProposalStatusBadge,
  ScanStatusBadge,
  SeverityBadge,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';
import type { Finding, FixProposal, Scan, Site } from '@/types/domain';

export default function DashboardPage() {
  const { profile, usage, integrations } = useAuth();
  const [sites, setSites] = useState<Site[]>([]);
  const [scans, setScans] = useState<Scan[]>([]);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [proposals, setProposals] = useState<FixProposal[]>([]);

  useEffect(() => {
    if (!profile) return;
    let active = true;
    Promise.all([
      apiFetch<{ sites: Site[] }>('/api/sites'),
      apiFetch<{ scans: Scan[] }>('/api/scans'),
      apiFetch<{ findings: Finding[] }>('/api/findings'),
      apiFetch<{ proposals: FixProposal[] }>('/api/fixes'),
    ])
      .then(([sRes, scRes, fRes, pRes]) => {
        if (!active) return;
        setSites(sRes.sites);
        setScans(scRes.scans);
        setFindings(fRes.findings);
        setProposals(pRes.proposals);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [profile]);

  const pendingApprovals = proposals.filter((p) => p.status === 'PENDING_APPROVAL');

  return (
    <AppShell
      title="Dashboard"
      subtitle="Overview of your registered websites, recent audits, priority findings, and daily quota."
      actions={
        <Link
          href="/sites"
          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          <Plus className="h-4 w-4" />
          Add Website
        </Link>
      }
    >
      {/* Metrics Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Active Websites</p>
          <p className="mt-2 text-3xl font-bold tabular-nums text-slate-900">{sites.length}</p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Daily Scan Credits</p>
          <p className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
            {usage ? `${usage.scanRemaining} / ${usage.scanLimit}` : '—'}
          </p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Daily AI Credits</p>
          <p className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
            {usage ? `${usage.aiRemaining} / ${usage.aiLimit}` : '—'}
          </p>
        </Card>
        <Card>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Pending Approvals</p>
          <p className="mt-2 text-3xl font-bold tabular-nums text-slate-900">
            {pendingApprovals.length}
          </p>
        </Card>
      </div>

      {/* Integration Status Banner */}
      {integrations && (
        <Card className="bg-slate-50">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-600">
            <span className="font-semibold text-slate-800">Provider Readiness:</span>
            <span>PostgreSQL: {integrations.databaseConfigured ? 'Configured' : 'Missing'}</span>
            <span>PageSpeed: {integrations.pagespeedConfigured ? 'Configured' : 'Missing API Key'}</span>
            <span>Gemini AI: {integrations.geminiConfigured ? 'Configured' : 'Missing API Key'}</span>
            <span>GitHub App: {integrations.githubAppConfigured ? 'Configured' : 'Not Configured'}</span>
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Recent Scans */}
        <Card>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Activity className="h-4 w-4 text-blue-600" />
              Recent Scans
            </h2>
            <Link href="/scans" className="text-xs font-medium text-blue-600 hover:underline">
              View all
            </Link>
          </div>
          {scans.length === 0 ? (
            <EmptyState
              icon={<Globe className="h-5 w-5" />}
              title="No scans yet"
              description="Register a website and run a mobile or desktop audit to inspect real findings."
              action={
                <Link href="/scans" className="text-sm font-semibold text-blue-600 hover:underline">
                  Run your first scan
                </Link>
              }
            />
          ) : (
            <ul className="divide-y divide-slate-100">
              {scans.slice(0, 5).map((scan) => (
                <li key={scan.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <Link
                      href={`/scans/${scan.id}`}
                      className="block truncate font-medium text-slate-900 hover:text-blue-600"
                    >
                      {scan.submittedUrl}
                    </Link>
                    <p className="text-xs text-slate-500">
                      {scan.deviceProfile} · {new Date(scan.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <ScanStatusBadge status={scan.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Priority Findings */}
        <Card>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-slate-900">Priority Findings</h2>
            <Link href="/fixes" className="text-xs font-medium text-blue-600 hover:underline">
              Fix Centre
            </Link>
          </div>
          {findings.length === 0 ? (
            <EmptyState
              title="No findings recorded"
              description="Findings from completed PageSpeed Insights audits will appear here ordered by priority."
            />
          ) : (
            <ul className="divide-y divide-slate-100">
              {findings.slice(0, 5).map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <Link
                      href={`/findings/${f.id}`}
                      className="block truncate font-medium text-slate-900 hover:text-blue-600"
                    >
                      {f.title}
                    </Link>
                    <p className="text-xs text-slate-500">
                      {f.category.replace('_', ' ')} · {f.ruleId}
                    </p>
                  </div>
                  <SeverityBadge severity={f.severity} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* Recent Fix Proposals */}
      <Card>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <CheckSquare className="h-4 w-4 text-emerald-600" />
            Recent Fix Proposals
          </h2>
          <Link href="/fixes" className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline">
            Open Fix Approval Centre
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
        {proposals.length === 0 ? (
          <p className="text-sm text-slate-600">
            No fix proposals created yet. Open any audit finding to create a structured fix proposal for human approval.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {proposals.slice(0, 5).map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                <Link
                  href={`/fixes/${p.id}`}
                  className="truncate font-medium text-slate-900 hover:text-blue-600"
                >
                  {p.title}
                </Link>
                <ProposalStatusBadge status={p.status} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </AppShell>
  );
}
