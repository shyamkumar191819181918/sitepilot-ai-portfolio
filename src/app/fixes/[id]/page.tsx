'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  ArrowLeft,
  CheckCircle2,
  GitPullRequest,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  Alert,
  Badge,
  Button,
  Card,
  DiffViewer,
  ProposalStatusBadge,
  Textarea,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';
import type { FixProposal, FixProposalReview, GitHubExecution } from '@/types/domain';

export default function FixDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { profile } = useAuth();

  const [proposal, setProposal] = useState<FixProposal | null>(null);
  const [reviews, setReviews] = useState<FixProposalReview[]>([]);
  const [executions, setExecutions] = useState<GitHubExecution[]>([]);
  const [comments, setComments] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{
        proposal: FixProposal;
        reviews: FixProposalReview[];
        executions: GitHubExecution[];
      }>(`/api/fixes/${id}`);
      setProposal(res.proposal);
      setReviews(res.reviews);
      setExecutions(res.executions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load proposal.');
    }
  }, [id]);

  useEffect(() => {
    if (!profile || !id) return;
    let active = true;
    apiFetch<{
      proposal: FixProposal;
      reviews: FixProposalReview[];
      executions: GitHubExecution[];
    }>(`/api/fixes/${id}`)
      .then((res) => {
        if (!active) return;
        setProposal(res.proposal);
        setReviews(res.reviews);
        setExecutions(res.executions);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load proposal.');
      });
    return () => {
      active = false;
    };
  }, [profile, id]);

  const act = async (action: 'approve' | 'reject' | 'reopen') => {
    if (!proposal) return;
    setError(null);
    setNotice(null);
    setBusy(action);
    try {
      await apiFetch(`/api/fixes/${id}/${action}`, {
        method: 'POST',
        json: {
          comments: comments.trim() || undefined,
          expectedContentHash: proposal.contentHash,
        },
      });
      setComments('');
      setNotice(`Proposal ${action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'reopened'}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} proposal.`);
    } finally {
      setBusy(null);
    }
  };

  const handleExecuteGitHub = async () => {
    if (!proposal?.repositoryId) return;
    setError(null);
    setNotice(null);
    setBusy('execute');
    try {
      const res = await apiFetch<{ execution: GitHubExecution }>(`/api/fixes/${id}/execute`, {
        method: 'POST',
        json: {
          repositoryId: proposal.repositoryId,
          expectedBaseCommitSha: proposal.baseCommitSha ?? undefined,
        },
      });
      setNotice(
        res.execution.prUrl
          ? `Pull request opened: ${res.execution.prUrl}`
          : `Execution status: ${res.execution.executionStatus}`
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GitHub execution failed.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <AppShell
      title={proposal ? proposal.title : 'Fix Proposal'}
      subtitle={proposal ? `Version ${proposal.version} · Content hash ${proposal.contentHash.slice(0, 12)}...` : 'Loading...'}
      actions={
        <Button variant="outline" size="sm" onClick={() => router.push('/fixes')}>
          <ArrowLeft className="h-4 w-4" />
          Fix Centre
        </Button>
      }
    >
      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      {proposal && (
        <>
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <ProposalStatusBadge status={proposal.status} />
              <Badge tone="slate">v{proposal.version}</Badge>
              {proposal.baseCommitSha && (
                <Badge tone="indigo">Base {proposal.baseCommitSha.slice(0, 7)}</Badge>
              )}
            </div>
            <div className="grid gap-4 text-sm text-slate-700">
              <div>
                <p className="font-semibold text-slate-900">Problem</p>
                <p className="mt-1 leading-relaxed">{proposal.problem}</p>
              </div>
              <div>
                <p className="font-semibold text-slate-900">Proposed Change</p>
                <p className="mt-1 whitespace-pre-wrap leading-relaxed">{proposal.proposedChange}</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-lg bg-slate-50 p-3 border border-slate-200">
                  <p className="font-semibold text-slate-900 text-xs uppercase">Expected Benefit</p>
                  <p className="mt-1 text-xs">{proposal.expectedBenefit}</p>
                </div>
                <div className="rounded-lg bg-amber-50 p-3 border border-amber-200">
                  <p className="font-semibold text-amber-900 text-xs uppercase">Risks</p>
                  <p className="mt-1 text-xs text-amber-900">{proposal.risks}</p>
                </div>
              </div>
              <div>
                <p className="font-semibold text-slate-900">Validation Plan</p>
                <p className="mt-1 leading-relaxed">{proposal.validationPlan}</p>
              </div>
            </div>
          </Card>

          {proposal.unifiedDiff && (
            <Card className="space-y-3">
              <h2 className="text-base font-semibold text-slate-900">Proposed Unified Diff</h2>
              <p className="text-xs text-slate-500">
                Target files: {proposal.targetFiles.join(', ') || 'None specified'}
              </p>
              <DiffViewer diff={proposal.unifiedDiff} />
            </Card>
          )}

          {/* Review Decision Controls */}
          <Card className="space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Human Review Decision</h2>
            <Textarea
              id="review-comments"
              label="Review comments (optional)"
              rows={2}
              value={comments}
              onChange={(e) => setComments(e.target.value)}
              placeholder="Record why you approved, rejected, or reopened this proposal..."
            />
            <div className="flex flex-wrap gap-3">
              {proposal.status === 'PENDING_APPROVAL' && (
                <>
                  <Button loading={busy === 'approve'} onClick={() => act('approve')}>
                    <CheckCircle2 className="h-4 w-4" />
                    Approve proposal
                  </Button>
                  <Button variant="danger" loading={busy === 'reject'} onClick={() => act('reject')}>
                    <XCircle className="h-4 w-4" />
                    Reject
                  </Button>
                </>
              )}
              {proposal.status === 'APPROVED' && (
                <>
                  <Button variant="danger" loading={busy === 'reject'} onClick={() => act('reject')}>
                    <XCircle className="h-4 w-4" />
                    Revoke / Reject
                  </Button>
                  {proposal.repositoryId && proposal.unifiedDiff && (
                    <Button variant="secondary" loading={busy === 'execute'} onClick={handleExecuteGitHub}>
                      <GitPullRequest className="h-4 w-4" />
                      Create Branch &amp; Open PR
                    </Button>
                  )}
                </>
              )}
              {proposal.status === 'REJECTED' && (
                <Button variant="outline" loading={busy === 'reopen'} onClick={() => act('reopen')}>
                  <RotateCcw className="h-4 w-4" />
                  Reopen for review
                </Button>
              )}
            </div>
          </Card>

          {/* GitHub Execution Records */}
          {executions.length > 0 && (
            <Card className="space-y-3">
              <h2 className="text-base font-semibold text-slate-900">GitHub Execution History</h2>
              <ul className="divide-y divide-slate-100 text-sm">
                {executions.map((ex) => (
                  <li key={ex.id} className="py-3 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={ex.executionStatus === 'pr_opened' ? 'emerald' : ex.executionStatus === 'failed' ? 'red' : 'blue'}>
                        {ex.executionStatus}
                      </Badge>
                      <span className="font-mono text-xs text-slate-600">{ex.featureBranch}</span>
                    </div>
                    {ex.prUrl && (
                      <a href={ex.prUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-blue-600 hover:underline">
                        Pull Request #{ex.prNumber}: {ex.prUrl}
                      </a>
                    )}
                    {ex.safeFailureMessage && (
                      <p className="text-xs text-red-700">{ex.safeFailureMessage}</p>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {/* Review History */}
          <Card className="space-y-3">
            <h2 className="text-base font-semibold text-slate-900">Approval Audit Log</h2>
            {reviews.length === 0 ? (
              <p className="text-sm text-slate-600">No review decisions recorded yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {reviews.map((r) => (
                  <li key={r.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <strong className="text-slate-900">{r.decision}</strong>{' '}
                      <span className="text-slate-500">v{r.approvedVersion} · {r.approvedContentHash.slice(0, 10)}</span>
                      {r.comments && <p className="text-slate-600 mt-0.5">{r.comments}</p>}
                    </div>
                    <span className="text-slate-500">{new Date(r.decidedAt).toLocaleString()}</span>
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
