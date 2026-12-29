'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Archive, LogOut, Save, Shield } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import { Alert, Button, Card, ConfirmDialog, Input } from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';

export default function SettingsPage() {
  const router = useRouter();
  const { profile, usage, refreshSession, signOut } = useAuth();
  const [draftName, setDraftName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const displayName = draftName ?? profile?.displayName ?? '';

  const handleUpdateName = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiFetch('/api/profile', {
        method: 'PATCH',
        json: { displayName: displayName.trim() },
      });
      setDraftName(null);
      await refreshSession();
      setNotice('Display name updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveAccount = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/profile/archive', { method: 'POST' });
      setArchiveOpen(false);
      await signOut();
      router.push('/auth/login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to archive account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell
      title="Settings"
      subtitle="Manage your profile, session security, daily quotas, connected repositories, and account archival."
    >
      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="text-base font-semibold text-slate-900">Account Profile</h2>
          <form onSubmit={handleUpdateName} className="mt-4 space-y-4">
            <Input
              id="display-name"
              label="Display name"
              required
              maxLength={120}
              value={displayName}
              onChange={(e) => setDraftName(e.target.value)}
            />
            <Input
              id="email-ro"
              label="Email"
              value={profile?.email ?? '—'}
              disabled
            />
            <Input
              id="uid-ro"
              label="Authoritative Firebase UID"
              value={profile?.uid ?? '—'}
              disabled
            />
            <Button type="submit" loading={busy} disabled={!profile}>
              <Save className="h-4 w-4" />
              Save changes
            </Button>
          </form>
        </Card>

        <Card className="space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Daily Usage &amp; Quotas</h2>
          {usage ? (
            <div className="space-y-4 text-sm">
              <div>
                <div className="flex justify-between text-xs font-medium text-slate-700 mb-1">
                  <span>Website Scans ({usage.periodDate} UTC)</span>
                  <span className="tabular-nums">{usage.scanCount} / {usage.scanLimit}</span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className="h-full bg-blue-600"
                    style={{ width: `${Math.min(100, (usage.scanCount / usage.scanLimit) * 100)}%` }}
                  />
                </div>
              </div>
              <div>
                <div className="flex justify-between text-xs font-medium text-slate-700 mb-1">
                  <span>Gemini AI Requests ({usage.periodDate} UTC)</span>
                  <span className="tabular-nums">{usage.aiRequestCount} / {usage.aiLimit}</span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className="h-full bg-indigo-600"
                    style={{ width: `${Math.min(100, (usage.aiRequestCount / usage.aiLimit) * 100)}%` }}
                  />
                </div>
              </div>
              <p className="text-xs text-slate-500">
                Burst protection: max {usage.burstLimit} scan/rescan requests per {usage.burstWindowSeconds}s per user (enforced via PostgreSQL).
              </p>
            </div>
          ) : (
            <p className="text-sm text-slate-600">Sign in to inspect your current daily usage.</p>
          )}
          <div className="pt-2">
            <Link href="/github" className="text-sm font-semibold text-blue-600 hover:underline">
              Manage connected GitHub repositories →
            </Link>
          </div>
        </Card>
      </div>

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
          <Shield className="h-4 w-4 text-emerald-600" />
          Session &amp; Security
        </h2>
        <p className="text-sm text-slate-600">
          Sessions use HttpOnly SameSite cookies paired with HMAC-signed double-submit CSRF tokens
          and Firebase token revocation checking.
        </p>
        <div className="flex flex-wrap gap-3 pt-1">
          <Button variant="outline" onClick={async () => { await signOut(); router.push('/auth/login'); }}>
            <LogOut className="h-4 w-4" />
            Sign out &amp; revoke session
          </Button>
          {profile && (
            <Button variant="danger" onClick={() => setArchiveOpen(true)}>
              <Archive className="h-4 w-4" />
              Archive account
            </Button>
          )}
        </div>
      </Card>

      <ConfirmDialog
        open={archiveOpen}
        title="Archive your account?"
        description="Archiving revokes your active session and blocks ordinary user-initiated reads and writes. Previously reserved background scan finalizations may still finish cleanly."
        confirmLabel="Archive account"
        danger
        loading={busy}
        onConfirm={handleArchiveAccount}
        onCancel={() => setArchiveOpen(false)}
      />
    </AppShell>
  );
}
