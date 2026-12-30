'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Compass } from 'lucide-react';
import { useAuth } from '@/components/auth/AuthProvider';
import { Alert, Button, Card, Input } from '@/components/ui/primitives';

function sanitizeNextPath(raw: string | null): string {
  if (!raw || typeof raw !== 'string') return '/dashboard';
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    trimmed.includes('://') ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return '/dashboard';
  }
  return trimmed;
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { signIn, firebaseConfigured } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nextPath = sanitizeNextPath(searchParams.get('next'));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await signIn(email.trim(), password);
      router.push(nextPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed. Please verify your credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="w-full max-w-md p-7">
      <h1 className="text-xl font-bold text-slate-900">Sign in to SitePilot AI</h1>
      <p className="mt-1 text-sm text-slate-600">
        Access your websites, audit reports, AI explanations, and Fix Approval Centre.
      </p>

      {!firebaseConfigured && (
        <Alert variant="warning" title="Firebase Authentication not configured" className="mt-4">
          Set the <code>NEXT_PUBLIC_FIREBASE_*</code> variables in <code>.env.local</code> to enable
          live account sign-in. See <code>docs/DEVELOPMENT_GUIDE.md</code> for setup steps.
        </Alert>
      )}

      {error && (
        <Alert variant="error" className="mt-4">
          {error}
        </Alert>
      )}

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <Input
          id="email"
          label="Email address"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
        />
        <Input
          id="password"
          label="Password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Enter your password"
        />
        <Button type="submit" loading={submitting} disabled={!firebaseConfigured} className="w-full">
          Sign in
        </Button>
      </form>

      <p className="mt-5 text-center text-sm text-slate-600">
        Don&apos;t have an account?{' '}
        <Link href="/auth/signup" className="font-semibold text-blue-600 hover:underline">
          Create an account
        </Link>
      </p>
    </Card>
  );
}

export default function LoginPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-12">
      <Link href="/" className="mb-8 flex items-center gap-2.5 text-lg font-bold text-slate-900">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-white">
          <Compass className="h-5 w-5" aria-hidden="true" />
        </span>
        SitePilot AI
      </Link>
      <React.Suspense fallback={<Card className="w-full max-w-md p-7 text-sm text-slate-600">Loading sign-in...</Card>}>
        <LoginForm />
      </React.Suspense>
    </main>
  );
}
