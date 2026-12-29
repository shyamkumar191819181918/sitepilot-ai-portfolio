'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Globe, Plus, ArrowRight } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import { Alert, Button, Card, EmptyState, Input } from '@/components/ui/primitives';
import { apiFetch } from '@/lib/client/api';
import type { Site } from '@/types/domain';

export default function SitesPage() {
  const { profile } = useAuth();
  const [sites, setSites] = useState<Site[]>([]);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!profile) return;
    let active = true;
    apiFetch<{ sites: Site[] }>('/api/sites')
      .then((data) => {
        if (active) setSites(data.sites);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [profile]);

  const handleAddSite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ site: Site }>('/api/sites', {
        method: 'POST',
        json: { name: name.trim(), url: url.trim() },
      });
      setSites((prev) => [res.site, ...prev]);
      setName('');
      setUrl('');
      setSuccess(`Registered "${res.site.name}" (${res.site.canonicalOrigin}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add website.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell
      title="Websites"
      subtitle="Register and manage public website origins for same-origin auditing. Archived URLs remain reserved."
    >
      <Card>
        <h2 className="text-base font-semibold text-slate-900">Register a website</h2>
        <p className="mt-1 text-xs text-slate-500">
          URLs are normalized to their canonical origin (e.g., https://example.com).
        </p>

        {error && <Alert variant="error" className="mt-4">{error}</Alert>}
        {success && <Alert variant="success" className="mt-4">{success}</Alert>}

        <form onSubmit={handleAddSite} className="mt-4 grid gap-4 sm:grid-cols-12 sm:items-end">
          <div className="sm:col-span-4">
            <Input
              id="site-name"
              label="Website name"
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Company Marketing Site"
            />
          </div>
          <div className="sm:col-span-6">
            <Input
              id="site-url"
              label="Website URL"
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com"
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" loading={submitting} disabled={!profile} className="w-full">
              <Plus className="h-4 w-4" />
              Add
            </Button>
          </div>
        </form>
      </Card>

      {sites.length === 0 ? (
        <EmptyState
          icon={<Globe className="h-6 w-6" />}
          title="No active websites"
          description="Add a website above to start running mobile and desktop PageSpeed Insights scans."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {sites.map((site) => (
            <Card key={site.id} className="flex flex-col justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-slate-900">{site.name}</h3>
                <p className="mt-0.5 font-mono text-xs text-slate-600 break-all">
                  {site.canonicalUrl}
                </p>
                <p className="mt-2 text-xs text-slate-500">
                  Registered {new Date(site.createdAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex justify-end">
                <Link
                  href={`/sites/${site.id}`}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-600 hover:underline"
                >
                  Open details &amp; scans
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}
