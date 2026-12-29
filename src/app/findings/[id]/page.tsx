'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, CheckSquare, ExternalLink, Sparkles, Wrench } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  Alert,
  Badge,
  Button,
  Card,
  ProposalStatusBadge,
  SeverityBadge,
} from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';
import type {
  AIExplanationRecord,
  AIRecommendationRecord,
  ExplanationMode,
  Finding,
  FixProposal,
  Scan,
} from '@/types/domain';

export default function FindingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { profile, refreshSession } = useAuth();

  const [finding, setFinding] = useState<Finding | null>(null);
  const [scan, setScan] = useState<Scan | null>(null);
  const [explanations, setExplanations] = useState<AIExplanationRecord[]>([]);
  const [recommendations, setRecommendations] = useState<AIRecommendationRecord[]>([]);
  const [proposals, setProposals] = useState<FixProposal[]>([]);
  const [mode, setMode] = useState<ExplanationMode>('simple');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{
        finding: Finding;
        scan: Scan;
        explanations: AIExplanationRecord[];
        recommendations: AIRecommendationRecord[];
        proposals: FixProposal[];
      }>(`/api/findings/${id}`);
      setFinding(res.finding);
      setScan(res.scan);
      setExplanations(res.explanations);
      setRecommendations(res.recommendations);
      setProposals(res.proposals);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load finding.');
    }
  }, [id]);

  useEffect(() => {
    if (!profile || !id) return;
    let active = true;
    apiFetch<{
      finding: Finding;
      scan: Scan;
      explanations: AIExplanationRecord[];
      recommendations: AIRecommendationRecord[];
      proposals: FixProposal[];
    }>(`/api/findings/${id}`)
      .then((res) => {
        if (!active) return;
        setFinding(res.finding);
        setScan(res.scan);
        setExplanations(res.explanations);
        setRecommendations(res.recommendations);
        setProposals(res.proposals);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load finding.');
      });
    return () => {
      active = false;
    };
  }, [profile, id]);

  const handleExplain = async () => {
    setError(null);
    setBusy('explain');
    try {
      await apiFetch(`/api/findings/${id}/explain`, {
        method: 'POST',
        json: { mode },
      });
      await Promise.all([load(), refreshSession()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI explanation failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleRecommend = async () => {
    setError(null);
    setBusy('recommend');
    try {
      await apiFetch(`/api/findings/${id}/recommendations`, {
        method: 'POST',
        json: {},
      });
      await Promise.all([load(), refreshSession()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI recommendation failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleCreateProposal = async () => {
    setError(null);
    setBusy('proposal');
    try {
      const res = await apiFetch<{ proposal: FixProposal }>(`/api/findings/${id}/fix`, {
        method: 'POST',
        json: { submitForApproval: true },
      });
      router.push(`/fixes/${res.proposal.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create fix proposal.');
    } finally {
      setBusy(null);
    }
  };

  const activeExplanation = explanations.find((e) => e.mode === mode);
  const latestRec = recommendations[0];

  return (
    <AppShell
      title={finding ? finding.title : 'Finding Details'}
      subtitle={finding ? `${finding.category.replace('_', ' ')} · ${finding.ruleId}` : 'Loading...'}
      actions={
        <div className="flex items-center gap-2">
          {scan && (
            <Button variant="outline" size="sm" onClick={() => router.push(`/scans/${scan.id}`)}>
              <ArrowLeft className="h-4 w-4" />
              Back to report
            </Button>
          )}
          <Button size="sm" loading={busy === 'proposal'} onClick={handleCreateProposal}>
            <CheckSquare className="h-4 w-4" />
            Create Fix Proposal
          </Button>
        </div>
      }
    >
      {error && <Alert variant="error">{error}</Alert>}

      {finding && (
        <>
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge severity={finding.severity} />
              <Badge tone="indigo">Priority P{finding.priority}</Badge>
              <Badge tone="slate">{finding.sourceEngine}</Badge>
              {finding.metricValue !== null && (
                <Badge tone="blue">
                  {finding.metricValue} {finding.metricUnit ?? ''}
                </Badge>
              )}
            </div>
            <p className="text-sm text-slate-700 leading-relaxed">{finding.description}</p>
            <div className="grid gap-3 rounded-lg bg-slate-50 p-4 text-xs sm:grid-cols-2">
              <div>
                <p className="font-semibold text-slate-600">Affected URL</p>
                <p className="mt-0.5 font-mono text-slate-900 break-all">{finding.affectedUrl}</p>
              </div>
              <div>
                <p className="font-semibold text-slate-600">Priority reason</p>
                <p className="mt-0.5 text-slate-800">{finding.priorityReason}</p>
              </div>
              {finding.affectedElement && (
                <div className="sm:col-span-2">
                  <p className="font-semibold text-slate-600">Affected element</p>
                  <p className="mt-0.5 font-mono text-slate-900 break-all">{finding.affectedElement}</p>
                </div>
              )}
              <div className="sm:col-span-2">
                <p className="font-semibold text-slate-600">Scanner recommended action</p>
                <p className="mt-0.5 text-slate-800">{finding.recommendedAction}</p>
              </div>
            </div>
            {finding.documentationUrl && (
              <a
                href={finding.documentationUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:underline"
              >
                Official standards documentation
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </Card>

          {/* Dual-Mode Gemini AI Explanations */}
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-blue-600" />
                AI Explanation
              </h2>
              <div className="flex items-center gap-2">
                <div className="inline-flex rounded-lg border border-slate-300 p-0.5 bg-slate-50">
                  {(['simple', 'developer'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMode(m)}
                      className={`rounded-md px-3 py-1 text-xs font-semibold capitalize cursor-pointer ${
                        mode === m ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      {m === 'simple' ? 'Simple Mode' : 'Developer Mode'}
                    </button>
                  ))}
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={busy === 'explain'}
                  onClick={handleExplain}
                >
                  Generate {mode === 'simple' ? 'Simple' : 'Developer'}
                </Button>
              </div>
            </div>

            {!activeExplanation ? (
              <p className="text-sm text-slate-600">
                No {mode === 'simple' ? 'Simple Mode' : 'Developer Mode'} explanation generated yet.
                Click Generate to run Gemini AI analysis (uses 1 daily AI credit).
              </p>
            ) : activeExplanation.structuredOutput.mode === 'simple' ? (
              <div className="space-y-3 text-sm text-slate-700">
                <p><strong>Summary:</strong> {activeExplanation.structuredOutput.summary}</p>
                <p><strong>Why it matters:</strong> {activeExplanation.structuredOutput.whyItMatters}</p>
                <p><strong>Business impact:</strong> {activeExplanation.structuredOutput.businessImpact}</p>
                <p><strong>Priority guidance:</strong> {activeExplanation.structuredOutput.priorityGuidance}</p>
                <div>
                  <p className="font-semibold text-slate-900">Next steps</p>
                  <ul className="mt-1 list-disc pl-5 space-y-1">
                    {activeExplanation.structuredOutput.nextSteps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 pt-2 text-xs">
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3">
                    <p className="font-semibold text-emerald-900">Confirmed facts</p>
                    <ul className="mt-1 list-disc pl-4 space-y-0.5 text-emerald-800">
                      {activeExplanation.structuredOutput.confirmedFacts.map((c, i) => <li key={i}>{c}</li>)}
                    </ul>
                  </div>
                  <div className="rounded-lg bg-amber-50 border border-amber-200 p-3">
                    <p className="font-semibold text-amber-900">Hypotheses to verify</p>
                    <ul className="mt-1 list-disc pl-4 space-y-0.5 text-amber-800">
                      {activeExplanation.structuredOutput.hypotheses.map((h, i) => <li key={i}>{h}</li>)}
                    </ul>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-sm text-slate-700">
                <p><strong>Technical description:</strong> {activeExplanation.structuredOutput.technicalDescription}</p>
                <p><strong>Evidence analysis:</strong> {activeExplanation.structuredOutput.evidenceAnalysis}</p>
                <p><strong>Browser behavior:</strong> {activeExplanation.structuredOutput.browserBehavior}</p>
                <div>
                  <p className="font-semibold text-slate-900">Suggested implementation</p>
                  <pre className="mt-1 whitespace-pre-wrap rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-100">
                    {activeExplanation.structuredOutput.suggestedImplementation}
                  </pre>
                </div>
                <p><strong>Validation method:</strong> {activeExplanation.structuredOutput.validationMethod}</p>
              </div>
            )}
          </Card>

          {/* AI Recommendation */}
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <Wrench className="h-4 w-4 text-indigo-600" />
                AI Recommendation
              </h2>
              <Button size="sm" variant="outline" loading={busy === 'recommend'} onClick={handleRecommend}>
                Generate recommendation
              </Button>
            </div>
            {!latestRec ? (
              <p className="text-sm text-slate-600">
                Generate a structured implementation recommendation including complexity, risks, and validation strategy.
              </p>
            ) : (
              <div className="space-y-3 text-sm text-slate-700">
                <div className="flex items-center gap-2">
                  <Badge tone="indigo">Complexity: {latestRec.complexity}</Badge>
                </div>
                <p><strong>Objective:</strong> {latestRec.structuredRecommendation.objective}</p>
                <p><strong>Proposed improvement:</strong> {latestRec.structuredRecommendation.proposedImprovement}</p>
                <p><strong>Expected benefit:</strong> {latestRec.expectedImpact}</p>
                <div>
                  <p className="font-semibold text-slate-900">Implementation steps</p>
                  <ol className="mt-1 list-decimal pl-5 space-y-1">
                    {latestRec.structuredRecommendation.implementationSteps.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ol>
                </div>
                <p><strong>Validation strategy:</strong> {latestRec.validationPlan}</p>
              </div>
            )}
          </Card>

          {/* Linked Fix Proposals */}
          <Card>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold text-slate-900">Fix Proposals</h2>
              <Link href={`/github?findingId=${finding.id}`} className="text-xs font-semibold text-blue-600 hover:underline">
                Map to GitHub repository
              </Link>
            </div>
            {proposals.length === 0 ? (
              <p className="text-sm text-slate-600">No proposals created for this finding yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {proposals.map((p) => (
                  <li key={p.id} className="flex items-center justify-between py-2.5 text-sm">
                    <Link href={`/fixes/${p.id}`} className="font-medium text-slate-900 hover:text-blue-600">
                      {p.title}
                    </Link>
                    <ProposalStatusBadge status={p.status} />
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
