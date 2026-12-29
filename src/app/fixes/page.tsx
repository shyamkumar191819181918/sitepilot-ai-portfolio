'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckSquare } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import { Card, EmptyState, ProposalStatusBadge } from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';
import type { FixProposal, ProposalStatus } from '@/types/domain';

const FILTERS: Array<'ALL' | ProposalStatus> = [
  'ALL',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'DRAFT',
];

export default function FixesPage() {
  const { profile } = useAuth();
  const [proposals, setProposals] = useState<FixProposal[]>([]);
  const [filter, setFilter] = useState<'ALL' | ProposalStatus>('ALL');

  useEffect(() => {
    if (!profile) return;
    const qs = filter === 'ALL' ? '' : `?status=${filter}`;
    apiFetch<{ proposals: FixProposal[] }>(`/api/fixes${qs}`)
      .then((res) => setProposals(res.proposals))
      .catch(() => undefined);
  }, [profile, filter]);

  return (
    <AppShell
      title="Fix Approval Centre"
      subtitle="No automated or AI output may modify a repository without explicit recorded human approval here."
    >
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((status) => (
          <button
            key={status}
            type="button"
            onClick={() => setFilter(status)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
              filter === status
                ? 'bg-slate-900 text-white'
                : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {status.replace('_', ' ')}
          </button>
        ))}
      </div>

      {proposals.length === 0 ? (
        <EmptyState
          icon={<CheckSquare className="h-6 w-6" />}
          title="No fix proposals in this view"
          description="Open any finding from an audit report or generate a GitHub code proposal to review it here."
        />
      ) : (
        <div className="space-y-3">
          {proposals.map((p) => (
            <Card key={p.id} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <ProposalStatusBadge status={p.status} />
                  <span className="font-mono text-xs text-slate-500">v{p.version}</span>
                  {p.unifiedDiff && (
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                      Has Diff
                    </span>
                  )}
                </div>
                <Link
                  href={`/fixes/${p.id}`}
                  className="block font-semibold text-slate-900 hover:text-blue-600"
                >
                  {p.title}
                </Link>
                <p className="text-xs text-slate-600 line-clamp-2">{p.problem}</p>
              </div>
              <Link
                href={`/fixes/${p.id}`}
                className="shrink-0 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                Review proposal
              </Link>
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}
