'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, GitBranch, ShieldCheck } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import { Alert, Button, Card } from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';

/**
 * Dedicated GitHub App Setup URL landing page.
 *
 * GitHub redirects here after a user installs or requests installation of the App
 * (with "Request user authorization (OAuth) during installation" DISABLED).
 *
 * Security invariant:
 *   `installation_id` and `setup_action` in the query string are treated STRICTLY
 *   as untrusted candidate hints — never as proof of ownership. Binding happens
 *   ONLY after the user starts the server-generated, one-time, UID-bound OAuth
 *   verification flow via POST /api/github/connect/start.
 */
function GitHubSetupContent() {
  const searchParams = useSearchParams();
  const { profile } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rawInstallId = searchParams.get('installation_id');
  const candidateInstallId =
    rawInstallId && /^\d+$/.test(rawInstallId) && Number(rawInstallId) > 0
      ? Number(rawInstallId)
      : null;
  const setupAction = searchParams.get('setup_action');
  const isOrgRequestPending = setupAction === 'request';

  const handleConnect = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ authorizeUrl: string }>('/api/github/connect/start', {
        method: 'POST',
        json: {
          purpose: 'install_connect',
          ...(candidateInstallId ? { expectedInstallationId: candidateInstallId } : {}),
        },
      });
      window.location.assign(res.authorizeUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start GitHub verification.');
      setBusy(false);
    }
  };

  return (
    <AppShell
      title="Finish Connecting GitHub"
      subtitle="Verify installation ownership through GitHub OAuth before SitePilot binds any repository."
      actions={
        <Link href="/github">
          <Button variant="outline" size="sm">
            <ArrowLeft className="h-4 w-4" />
            Back to GitHub
          </Button>
        </Link>
      }
    >
      {error && <Alert variant="error">{error}</Alert>}

      <Card className="space-y-4 max-w-2xl">
        <div className="flex items-center gap-2 text-slate-900">
          <GitBranch className="h-5 w-5 text-blue-600" />
          <h2 className="text-base font-semibold">
            {isOrgRequestPending
              ? 'Organization Installation Request Pending'
              : 'Verify Your GitHub Installation'}
          </h2>
        </div>

        {isOrgRequestPending ? (
          <Alert variant="warning" title="Awaiting organization owner approval">
            Your request to install the GitHub App on an organization is pending approval.
            SitePilot will not bind this installation until an organization owner approves it.
            Once approved, return to the GitHub Integration page and click{' '}
            <strong>Connect GitHub Account</strong> to verify ownership as an organization admin.
          </Alert>
        ) : (
          <>
            <p className="text-sm text-slate-600 leading-relaxed">
              No GitHub installation has been connected to your SitePilot account yet.
              {candidateInstallId ? (
                <>
                  {' '}
                  GitHub returned candidate installation <code>#{candidateInstallId}</code> (not
                  yet trusted).
                </>
              ) : null}{' '}
              Click below to complete GitHub OAuth verification so SitePilot can confirm your
              GitHub identity, app ID, suspension state, and organization admin authority.
            </p>
            {!profile ? (
              <Alert variant="info" title="Sign in required">
                Please{' '}
                <Link
                  href={`/auth/login?next=${encodeURIComponent(
                    candidateInstallId
                      ? `/github/setup?installation_id=${candidateInstallId}${setupAction ? `&setup_action=${encodeURIComponent(setupAction)}` : ''}`
                      : '/github/setup'
                  )}`}
                  className="font-semibold text-blue-700 underline"
                >
                  sign in to SitePilot
                </Link>{' '}
                before verifying your GitHub installation.
              </Alert>
            ) : (
              <div className="flex flex-wrap gap-3">
                <Button loading={busy} onClick={handleConnect}>
                  <ShieldCheck className="h-4 w-4" />
                  Connect GitHub account
                </Button>
                <Link href="/github">
                  <Button variant="outline">Cancel</Button>
                </Link>
              </div>
            )}
          </>
        )}
      </Card>
    </AppShell>
  );
}

export default function GitHubSetupPage() {
  return (
    <React.Suspense
      fallback={<div className="p-8 text-sm text-slate-600">Loading GitHub setup...</div>}
    >
      <GitHubSetupContent />
    </React.Suspense>
  );
}
