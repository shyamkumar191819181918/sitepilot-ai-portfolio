'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { FileCode2, FolderGit2, GitBranch, Search, ShieldCheck, Trash2 } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import { Alert, Badge, Button, Card, Input } from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';
import type { FixProposal, GitHubInstallation, GitHubRepository } from '@/types/domain';

interface TreeEntry {
  path: string;
  type: string;
  size?: number;
}

interface CandidateMatch {
  path: string;
  confidence: 'medium' | 'low';
  reason: string;
}

const CALLBACK_MESSAGES: Record<string, { variant: 'error' | 'warning' | 'success'; text: string }> = {
  connected: {
    variant: 'success',
    text: 'Verified GitHub App installation(s) connected and repositories synchronized.',
  },
  org_install_pending: {
    variant: 'warning',
    text: 'Organization installation request is pending approval by an organization owner. Once approved on GitHub, click Connect GitHub Account again to verify and bind it.',
  },
  oauth_denied: {
    variant: 'error',
    text: 'GitHub authorization was denied or canceled.',
  },
  oauth_missing_params: {
    variant: 'error',
    text: 'GitHub callback was missing required authorization parameters. Please try again.',
  },
  oauth_invalid_state: {
    variant: 'error',
    text: 'GitHub connection session expired, was already used, or belongs to a different account. Please start a fresh connection.',
  },
  org_admin_required: {
    variant: 'error',
    text: 'Organization installations require an active organization administrator role to connect.',
  },
  installation_suspended: {
    variant: 'warning',
    text: 'The selected GitHub App installation is suspended. Unsuspend it on GitHub and re-verify before connecting.',
  },
  installation_already_claimed: {
    variant: 'error',
    text: 'This GitHub installation is already reserved or connected to another SitePilot account.',
  },
  installation_not_authorized: {
    variant: 'error',
    text: 'Your authenticated GitHub user does not have access to the requested installation for this app.',
  },
  no_accessible_installations: {
    variant: 'warning',
    text: 'No installations for this GitHub App were found for your GitHub account. Install the app on GitHub first, then retry.',
  },
  no_eligible_installations: {
    variant: 'warning',
    text: 'No eligible active GitHub installations could be verified for connection.',
  },
  github_not_configured: {
    variant: 'error',
    text: 'GitHub App credentials are not configured on the server.',
  },
  oauth_failed: {
    variant: 'error',
    text: 'Could not complete verified GitHub OAuth connection. Please try again.',
  },
};

function GitHubContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { profile } = useAuth();

  const [installations, setInstallations] = useState<GitHubInstallation[]>([]);
  const [repositories, setRepositories] = useState<GitHubRepository[]>([]);
  const [appConfigured, setAppConfigured] = useState<boolean>(false);
  const [oauthConfigured, setOauthConfigured] = useState<boolean>(false);
  const [appSlug, setAppSlug] = useState<string | null>(null);
  const [selectedRepoId, setSelectedRepoId] = useState('');
  const [tree, setTree] = useState<TreeEntry[]>([]);
  const [fileContent, setFileContent] = useState<{ path: string; content: string } | null>(null);
  const [findingIdInput, setFindingIdInput] = useState(searchParams.get('findingId') ?? '');
  const [mappingMatches, setMappingMatches] = useState<CandidateMatch[]>([]);
  const [uncertaintyNote, setUncertaintyNote] = useState<string | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const callbackError = searchParams.get('error');
  const callbackNotice = searchParams.get('notice');
  const callbackBanner = callbackError
    ? CALLBACK_MESSAGES[callbackError] ?? CALLBACK_MESSAGES.oauth_failed
    : callbackNotice
      ? CALLBACK_MESSAGES[callbackNotice] ?? null
      : null;

  const load = useCallback(async () => {
    try {
      const [iRes, rRes] = await Promise.all([
        apiFetch<{
          installations: GitHubInstallation[];
          configured: boolean;
          oauthConfigured: boolean;
          appSlug: string | null;
        }>('/api/github/installations'),
        apiFetch<{ repositories: GitHubRepository[] }>('/api/github/repositories'),
      ]);
      setInstallations(iRes.installations);
      setAppConfigured(iRes.configured);
      setOauthConfigured(iRes.oauthConfigured);
      setAppSlug(iRes.appSlug);
      setRepositories(rRes.repositories);
    } catch {
      // handled by shell
    }
  }, []);

  useEffect(() => {
    if (!profile) return;
    let active = true;
    Promise.all([
      apiFetch<{
        installations: GitHubInstallation[];
        configured: boolean;
        oauthConfigured: boolean;
        appSlug: string | null;
      }>('/api/github/installations'),
      apiFetch<{ repositories: GitHubRepository[] }>('/api/github/repositories'),
    ])
      .then(([iRes, rRes]) => {
        if (!active) return;
        setInstallations(iRes.installations);
        setAppConfigured(iRes.configured);
        setOauthConfigured(iRes.oauthConfigured);
        setAppSlug(iRes.appSlug);
        setRepositories(rRes.repositories);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [profile]);

  const handleStartOAuthConnect = async (purpose: 'install_connect' | 'reconnect' = 'install_connect') => {
    setError(null);
    setNotice(null);
    setBusy('connect');
    try {
      const res = await apiFetch<{ authorizeUrl: string }>('/api/github/connect/start', {
        method: 'POST',
        json: { purpose },
      });
      window.location.assign(res.authorizeUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start GitHub OAuth verification.');
      setBusy(null);
    }
  };

  const handleDisconnect = async (installRecordId: string) => {
    setBusy(installRecordId);
    setError(null);
    try {
      await apiFetch(`/api/github/installations/${installRecordId}`, { method: 'DELETE' });
      setNotice('GitHub installation disconnected.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleToggleSelectRepo = async (repo: GitHubRepository) => {
    setBusy(repo.id);
    setError(null);
    try {
      await apiFetch('/api/github/repositories/select', {
        method: 'POST',
        json: { repositoryId: repo.id, isSelected: !repo.isSelected },
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Selection update failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleInspectTree = async (repoId: string) => {
    setSelectedRepoId(repoId);
    setFileContent(null);
    setBusy('tree');
    setError(null);
    try {
      const res = await apiFetch<{ tree: TreeEntry[] }>(`/api/github/repositories/${repoId}/tree`);
      setTree(res.tree);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not inspect repository tree.');
    } finally {
      setBusy(null);
    }
  };

  const handleInspectFile = async (path: string) => {
    if (!selectedRepoId) return;
    setBusy('file');
    setError(null);
    try {
      const res = await apiFetch<{ file: { path: string; content: string } }>(
        `/api/github/repositories/${selectedRepoId}/file?path=${encodeURIComponent(path)}`
      );
      setFileContent(res.file);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read file.');
    } finally {
      setBusy(null);
    }
  };

  const handleMapFinding = async () => {
    if (!selectedRepoId || !findingIdInput.trim()) return;
    setBusy('map');
    setError(null);
    try {
      const res = await apiFetch<{ matches: CandidateMatch[]; uncertaintyNote: string }>(
        '/api/github/map-finding',
        {
          method: 'POST',
          json: { findingId: findingIdInput.trim(), repositoryId: selectedRepoId },
        }
      );
      setMappingMatches(res.matches);
      setUncertaintyNote(res.uncertaintyNote);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Finding mapping failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleGenerateProposal = async () => {
    if (!selectedRepoId || !findingIdInput.trim() || selectedPaths.length === 0) return;
    setBusy('propose');
    setError(null);
    try {
      const res = await apiFetch<{ proposal: FixProposal }>('/api/github/code-proposal', {
        method: 'POST',
        json: {
          findingId: findingIdInput.trim(),
          repositoryId: selectedRepoId,
          targetPaths: selectedPaths.slice(0, 5),
        },
      });
      router.push(`/fixes/${res.proposal.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Code proposal generation failed.');
    } finally {
      setBusy(null);
    }
  };

  const toggleTargetPath = (path: string) => {
    setSelectedPaths((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path].slice(0, 5)
    );
  };

  return (
    <AppShell
      title="GitHub Integration"
      subtitle="Connect a verified GitHub App installation, inspect repositories, map findings to candidate source files, and draft approval-gated PR proposals."
    >
      {(!appConfigured || !oauthConfigured) && (
        <Alert variant="warning" title="GitHub App OAuth not fully configured on server">
          Configure <code>GITHUB_APP_ID</code>, <code>GITHUB_APP_CLIENT_ID</code>,{' '}
          <code>GITHUB_APP_CLIENT_SECRET</code>, <code>GITHUB_APP_PRIVATE_KEY</code>, and{' '}
          <code>GITHUB_WEBHOOK_SECRET</code> in your server environment to enable verified GitHub
          App connection and PR creation.
        </Alert>
      )}
      {callbackBanner && <Alert variant={callbackBanner.variant}>{callbackBanner.text}</Alert>}
      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-slate-700" />
            Verified GitHub App Connection
          </h2>
          {appSlug && (
            <a
              href={`https://github.com/apps/${appSlug}/installations/new`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-blue-600 hover:underline"
            >
              Install on GitHub
            </a>
          )}
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">
          For first-time setup, click <strong>Install on GitHub</strong>; GitHub will redirect to{' '}
          <code>/github/setup</code> without binding anything until you complete OAuth
          verification. For existing installations, click <strong>Connect GitHub Account</strong>.
          Arbitrary installation ID submission is disabled. Organization installations require an
          active organization administrator role.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button
            loading={busy === 'connect'}
            disabled={!appConfigured || !oauthConfigured}
            onClick={() => handleStartOAuthConnect('install_connect')}
          >
            <ShieldCheck className="h-4 w-4" />
            Connect GitHub Account
          </Button>
          <Button
            variant="outline"
            disabled={!appConfigured || !oauthConfigured || busy === 'connect'}
            onClick={() => handleStartOAuthConnect('reconnect')}
          >
            Re-verify &amp; Sync Installations
          </Button>
        </div>

        {installations.length > 0 && (
          <ul className="divide-y divide-slate-100 pt-2">
            {installations.map((inst) => (
              <li key={inst.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <div>
                  <p className="font-medium text-slate-900">{inst.accountLogin} ({inst.accountType})</p>
                  <p className="text-xs text-slate-500">
                    Installation #{inst.installationId}
                    {inst.accountId ? ` · Account ID ${inst.accountId}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge
                    tone={
                      inst.status === 'active'
                        ? 'emerald'
                        : inst.status === 'suspended'
                          ? 'amber'
                          : 'slate'
                    }
                  >
                    {inst.status}
                  </Badge>
                  {inst.status === 'active' && (
                    <Button
                      size="sm"
                      variant="outline"
                      loading={busy === inst.id}
                      onClick={() => handleDisconnect(inst.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Disconnect
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* Connected Repositories */}
      <Card className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
          <FolderGit2 className="h-4 w-4 text-blue-600" />
          Connected Repositories
        </h2>
        {repositories.length === 0 ? (
          <p className="text-sm text-slate-600">No repositories connected yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {repositories.map((repo) => (
              <li key={repo.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div>
                  <p className="font-mono font-medium text-slate-900">{repo.fullName}</p>
                  <p className="text-xs text-slate-500">
                    Default branch: {repo.defaultBranch} · {repo.isPrivate ? 'Private' : 'Public'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant={repo.isSelected ? 'secondary' : 'outline'}
                    onClick={() => handleToggleSelectRepo(repo)}
                  >
                    {repo.isSelected ? 'Selected' : 'Select'}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleInspectTree(repo.id)}
                  >
                    Inspect files
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* File Inspection & Mapping */}
      {selectedRepoId && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="space-y-4">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Search className="h-4 w-4 text-indigo-600" />
              Map Finding to Source Files
            </h2>
            <div className="flex gap-2 items-end">
              <div className="flex-1">
                <Input
                  id="map-finding-id"
                  label="Finding UUID"
                  value={findingIdInput}
                  onChange={(e) => setFindingIdInput(e.target.value)}
                  placeholder="Paste a finding UUID"
                />
              </div>
              <Button size="sm" loading={busy === 'map'} onClick={handleMapFinding}>
                Map files
              </Button>
            </div>
            {uncertaintyNote && (
              <Alert variant="info">{uncertaintyNote}</Alert>
            )}
            {mappingMatches.length > 0 && (
              <ul className="space-y-2 text-xs">
                {mappingMatches.map((m) => (
                  <li key={m.path} className="rounded-lg border border-slate-200 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-slate-900">{m.path}</span>
                      <Badge tone={m.confidence === 'medium' ? 'blue' : 'slate'}>{m.confidence}</Badge>
                    </div>
                    <p className="mt-1 text-slate-600">{m.reason}</p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleInspectFile(m.path)}
                        className="text-blue-600 font-semibold hover:underline cursor-pointer"
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleTargetPath(m.path)}
                        className="text-indigo-600 font-semibold hover:underline cursor-pointer"
                      >
                        {selectedPaths.includes(m.path) ? 'Remove from proposal' : 'Add to proposal'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="border-t border-slate-200 pt-3">
              <p className="text-xs font-semibold text-slate-700 mb-2">
                Selected target files ({selectedPaths.length}/5): {selectedPaths.join(', ') || 'none'}
              </p>
              <Button
                loading={busy === 'propose'}
                disabled={!findingIdInput.trim() || selectedPaths.length === 0}
                onClick={handleGenerateProposal}
              >
                Generate AI Code Proposal (for approval)
              </Button>
            </div>
          </Card>

          <Card className="space-y-3">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <FileCode2 className="h-4 w-4 text-slate-700" />
              Repository Files ({tree.length})
            </h2>
            <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
              {tree.slice(0, 100).map((entry) => (
                <div key={entry.path} className="flex items-center justify-between px-3 py-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => handleInspectFile(entry.path)}
                    className="font-mono text-slate-800 hover:text-blue-600 truncate text-left cursor-pointer"
                  >
                    {entry.path}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleTargetPath(entry.path)}
                    className="ml-2 shrink-0 text-[11px] font-medium text-indigo-600 hover:underline cursor-pointer"
                  >
                    {selectedPaths.includes(entry.path) ? 'Selected' : 'Select'}
                  </button>
                </div>
              ))}
            </div>
            {fileContent && (
              <div>
                <p className="text-xs font-mono font-semibold text-slate-700 mb-1">{fileContent.path}</p>
                <pre className="max-h-72 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-100">
                  {fileContent.content}
                </pre>
              </div>
            )}
          </Card>
        </div>
      )}
    </AppShell>
  );
}

export default function GitHubPage() {
  return (
    <React.Suspense fallback={<div className="p-8 text-sm text-slate-600">Loading GitHub integration...</div>}>
      <GitHubContent />
    </React.Suspense>
  );
}
